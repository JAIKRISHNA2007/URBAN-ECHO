import { checkAll } from './staging-checks.mjs';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { createClient } from '@supabase/supabase-js';

// Synthetic 16×16 gradient fixtures from the Stage 4 decoder regression tests.
const images = {
  'image/jpeg':
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAAQABADAREAAhEBAxEB/8QAFgABAQEAAAAAAAAAAAAAAAAAAAcI/8QAFxAAAwEAAAAAAAAAAAAAAAAAAAEVUv/EABYBAQEBAAAAAAAAAAAAAAAAAAAIBP/EABcRAAMBAAAAAAAAAAAAAAAAAAAWYhf/2gAMAwEAAhEDEQA/AMsXVszZ1BfD5QurYzqA+UTy6tl551BFj5QurYzqA+Uf/9k=',
  'image/png':
    'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQBAMAAADt3eJSAAAAMFBMVEX/AADuABHdACLMADO7AESqAFWZAGaIAHd3AIhmAJlVAKpEALszAMwiAN0RAO4AAP8lworGAAAAO0lEQVQI1zXBwQAAIQAAwVVIIYUUUkghhRRSSCGFUziFFFKozzYDTxBRJJFFEVU00cUQU3ziF0tscXQBlZU/wUAVODIAAAAASUVORK5CYII=',
  'image/webp':
    'UklGRkoAAABXRUJQVlA4ID4AAAAwAgCdASoQABAAAgA0JbACdGuA/wAFu1l1EAD+9YZ6ZaqopAwE3//bTZX7eTX/3CMKP/+5zPdRWtkLpAAAAA==',
};

// RGBA8 PNG control. The primary PNG fixture remains indexed color.
const rgbaControl = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAJ0lEQVQ4y2P8z8Dwn4ECwPKeQZAS/aMGjBowagC1DGBkYPhPUXYGADgUEjfsafohAAAAAElFTkSuQmCC',
  'base64',
);

const origin = 'http://127.0.0.1:54321';
const bucket = 'issue-media';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const jpg = 'image/jpeg';
const png = 'image/png';
const fixture = (mime) => Buffer.from(images[mime], 'base64');
const blob = (bytes, mime) => new Blob([bytes], { type: mime });
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
class IntegrationFailure extends Error {}
const requireThat = (condition, label) => {
  if (!condition) throw new IntegrationFailure(label);
};

function localSignedDownload(value) {
  const url = new URL(value);
  requireThat(
    url.pathname.startsWith('/storage/v1/object/sign/issue-media/') &&
      !url.username &&
      !url.password &&
      (url.origin === origin ||
        (url.protocol === 'http:' &&
          url.port === '8000' &&
          ['kong', 'supabase_kong_urban-echo-local'].includes(url.hostname))),
    'NONLOCAL_SIGNED_DOWNLOAD',
  );
  return origin + url.pathname + url.search;
}

async function localFetch(input, init) {
  const url = new URL(input instanceof Request ? input.url : input);
  requireThat(
    url.origin === origin && !url.username && !url.password,
    'NONLOCAL_ENDPOINT',
  );
  return fetch(input, {
    ...init,
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
}

async function main() {
  const status = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  const api = new URL(status.API_URL);
  const db = new URL(status.DB_URL);
  requireThat(
    api.origin === origin &&
      api.pathname === '/' &&
      !api.username &&
      !api.password &&
      ['postgresql:', 'postgres:'].includes(db.protocol) &&
      db.hostname === '127.0.0.1' &&
      db.port === '54322' &&
      db.pathname === '/postgres' &&
      db.search === '',
    'NONLOCAL_STACK',
  );
  const publicKey = status.PUBLISHABLE_KEY ?? status.ANON_KEY;
  const serviceKey = status.SECRET_KEY ?? status.SERVICE_ROLE_KEY;
  requireThat(
    publicKey && serviceKey && publicKey !== serviceKey,
    'MISSING_LOCAL_KEYS',
  );
  const sql = (query) =>
    execFileSync(
      'psql',
      [
        '-XAtq',
        '-v',
        'ON_ERROR_STOP=1',
        '-h',
        '127.0.0.1',
        '-p',
        '54322',
        '-U',
        decodeURIComponent(db.username),
        '-d',
        'postgres',
      ],
      {
        input: query,
        encoding: 'utf8',
        timeout: 15_000,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          PATH: process.env.PATH,
          PGPASSWORD: decodeURIComponent(db.password),
          PGCONNECT_TIMEOUT: '5',
        },
      },
    ).trim();
  const staging = process.argv[3] === 'staging';
  const versions =
    '20261127144209,20261127144410,20261128044744,20261130052954' +
    (staging ? ',20261202090000,20261202090100' : '');
  requireThat(
    sql(
      "select string_agg(version, ',' order by version) from supabase_migrations.schema_migrations",
    ) === versions,
    'MIGRATION_HISTORY',
  );
  requireThat(
    sql(`
    select count(*) from storage.buckets
    where id='issue-media' and not public and file_size_limit=5242880
      and allowed_mime_types @> array['image/jpeg','image/png','image/webp']::text[];
    select count(*) from public.villages;
    select count(*) from public.villages where code in ('DEMO-A','DEMO-B') and enrollment_code_hash='disabled';
  `) === '1\n2\n2',
    'FICTIONAL_STACK_OR_BUCKET',
  );
  console.log(
    'PASS expected migrations, two closed fictional villages, and private bucket',
  );

  const makeClient = (key) =>
    createClient(origin, key, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: { fetch: localFetch },
    });
  const admin = makeClient(serviceKey);
  const anonymous = makeClient(publicKey).storage.from(bucket);
  async function account(label, village, role) {
    const email = `${label}-${randomUUID()}@example.com`;
    const password = randomUUID() + randomUUID();
    const created = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    const id = created.data?.user?.id;
    requireThat(!created.error && uuid.test(id ?? ''), 'LOCAL_AUTH_CREATE');
    if (village) {
      sql(`insert into public.memberships(user_id,village_id,role,active)
        select '${id}',id,'${role}',true from public.villages where code='${village}';`);
    }
    const client = makeClient(publicKey);
    const login = await client.auth.signInWithPassword({ email, password });
    requireThat(
      !login.error && login.data.session?.access_token,
      'LOCAL_AUTH_LOGIN',
    );
    return {
      id,
      client,
      token: login.data.session.access_token,
      storage: client.storage.from(bucket),
    };
  }
  const owner = await account('owner', 'DEMO-A', 'resident');
  const peer = await account('peer', 'DEMO-A', 'resident');
  const staff = await account('staff', 'DEMO-A', 'staff');
  const outside = await account('outside', 'DEMO-B', 'staff');
  const unenrolled = await account('unenrolled');
  async function call(actor, action, payload, id = randomUUID()) {
    const response = await localFetch(`${origin}/functions/v1/api`, {
      method: 'POST',
      headers: {
        apikey: publicKey,
        authorization: `Bearer ${actor.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ api_version: 1, request_id: id, action, payload }),
    });
    const body = await response.json().catch(() => null);
    return {
      status: response.status,
      stage: response.headers.get('x-civic-report-stage'),
      body,
    };
  }
  const startDeadline = Date.now() + 90_000;
  let ready = false;
  while (Date.now() < startDeadline) {
    const result = await call(owner, 'me', {}).catch(() => null);
    if (result?.status === 200 && result.body?.ok) {
      ready = true;
      break;
    }
    await sleep(2_000);
  }
  requireThat(ready, 'EDGE_STARTUP_OR_AUTH');
  const probe = await call(owner, 'report_create', {});
  requireThat(
    probe.status === 400 &&
      probe.body?.error?.code === 'invalid_request' &&
      probe.stage === 'request-contract',
    'LOCAL_REPORT_DIAGNOSTICS_UNAVAILABLE',
  );
  const stages = new Map([
    ['authentication', 'AUTHENTICATION'],
    ['request-contract', 'REQUEST_CONTRACT'],
    ['reservation-rpc', 'RESERVATION_RPC'],
    ['resolution-media-prepare', 'RESOLUTION_MEDIA_PREPARE'],
    ['storage-download', 'STORAGE_DOWNLOAD'],
    ['image-preflight', 'IMAGE_PREFLIGHT'],
    ['wasm-decoder', 'WASM_DECODER'],
    ['media-digest', 'MEDIA_DIGEST'],
    ['attachment-rpc', 'ATTACHMENT_RPC'],
    ['response-contract', 'RESPONSE_CONTRACT'],
  ]);
  const safeCodes = new Set([
    'unauthenticated',
    'forbidden',
    'invalid_request',
    'invalid_media',
    'not_found',
    'unavailable',
    'request_conflict',
    'rate_limited',
    'invalid_transition',
    'stale_version',
  ]);
  function reportFailure(result) {
    const code = result.body?.error?.code;
    const stage =
      stages.get(result.stage) ??
      (result.status === 401 ? 'AUTHENTICATION' : 'REPORT_STAGE_UNKNOWN');
    return `HTTP ${result.status} ${stage} ${safeCodes.has(code) ? code : 'unknown_code'}`;
  }
  const good = (result, label) => {
    requireThat(
      result.status === 200 && result.body?.ok === true,
      label === 'admin_resolve' ? label + ' ' + reportFailure(result) : label,
    );
    return result.body.data;
  };
  const denied = (result, code, label) => {
    requireThat(
      result.status >= 400 &&
        result.status < 500 &&
        result.body?.error?.code === code,
      label,
    );
  };
  const storageDenied = (result, label) => {
    const status = Number(result.error?.statusCode ?? result.error?.status);
    requireThat(
      [400, 401, 403, 404, 409, 413, 415, 422].includes(status),
      label,
    );
  };
  const reportPayload = (id) => ({
    category: 'roads',
    description: 'Fictional report for local integration',
    location: {
      lat: 12.9,
      lng: 80,
      accuracy_m: null,
      source: 'manual',
      landmark: null,
    },
    visibility: 'anonymous',
    media_ids: id ? [id] : [],
    user_severity: null,
    ai_consent: false,
    source_language: 'en',
  });
  if (staging) {
    const administrator = await account('administrator', 'DEMO-A', 'admin');
    const act = async (user, name, payload) =>
      good(await call(user, name, payload), name);
    const issue = await act(owner, 'report_create', reportPayload(null));
    const id = issue.issue_id;
    requireThat(uuid.test(id), 'ISSUE_ID');
    denied(
      await call(outside, 'admin_issue_get', { issue_id: id }),
      'not_found',
      'VILLAGE_ISOLATION',
    );
    denied(
      await call(owner, 'admin_staff_list', {}),
      'forbidden',
      'RESIDENT_DENIED',
    );
    await act(administrator, 'admin_staff_list', {});
    const { verifyDashboard } = await import('./staging-browser.mjs');
    const dashboardFailures = await checkAll([
      [
        'SIGNED_IN_DASHBOARD',
        async () => {
          await verifyDashboard({
            owner,
            staff,
            administrator,
            publicKey,
            issueId: id,
          });
          return true;
        },
      ],
    ]);
    await owner.client.realtime.setAuth(owner.token);
    const channel = owner.client.channel('acceptance-inbox', {
      config: { postgres_changes_options: { wait: true, timeout: 10000 } },
    });
    let streamError = false;
    let eventCount = 0;
    channel.on('system', {}, (event) => {
      if (event.extension === 'postgres_changes' && event.status === 'error')
        streamError = true;
    });
    let observed = false;
    channel.on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'notifications',
        filter: 'user_id=eq.' + owner.id,
      },
      (change) => {
        eventCount++;
        if (change.new.issue_id === id && change.new.user_id === owner.id)
          observed = true;
      },
    );
    const joined = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), 15000);
      channel.subscribe((status) => {
        if (['TIMED_OUT', 'CHANNEL_ERROR', 'CLOSED'].includes(status)) {
          clearTimeout(timer);
          resolve(false);
        }
        if (status === 'SUBSCRIBED') {
          clearTimeout(timer);
          resolve(true);
        }
      });
    });
    try {
      let step = await act(staff, 'admin_review', {
        issue_id: id,
        expected_version: 1,
        category: 'roads',
        public_visible: false,
        public_summary: null,
        official_priority: null,
        verified_severity: 2,
        reason: 'Fixture verified',
      });
      const rules = await act(staff, 'admin_routing_list', {});
      step = await act(staff, 'admin_assign', {
        issue_id: id,
        expected_version: step.version,
        team_id: rules.items.find((r) => r.category === 'roads').team_id,
        user_id: null,
      });
      step = await act(staff, 'admin_transition', {
        issue_id: id,
        expected_version: step.version,
        to_status: 'in_progress',
        reason: 'Fixture repair',
      });
      sql(
        "update public.issues set resolution_due_at=now()-interval '1 hour' where id='" +
          id +
          "'",
      );
      requireThat(
        sql('select civic_private.escalate_overdue()') === '1',
        'ESCALATION',
      );
      requireThat(
        sql('select civic_private.escalate_overdue()') === '0',
        'ESCALATION_REPLAY',
      );
      const afterPhoto = fixture(png);
      const reservation = await act(staff, 'upload_reserve', {
        purpose: 'resolution',
        mime_type: png,
        byte_size: afterPhoto.length,
      });
      const transfer = await staff.storage.uploadToSignedUrl(
        reservation.storage_path,
        reservation.upload_token,
        blob(afterPhoto, png),
        { contentType: png, upsert: false },
      );
      requireThat(!transfer.error, 'AFTER_PHOTO_UPLOAD');
      const resolved = await act(staff, 'admin_resolve', {
        issue_id: id,
        expected_version: step.version,
        action_summary: 'Fixture repair complete',
        media_ids: [reservation.media_id],
      });
      const media = { media_id: reservation.media_id };
      const signed = await act(staff, 'media_read', media);
      const download = await localFetch(localSignedDownload(signed.url));
      requireThat(
        download.ok &&
          digest(Buffer.from(await download.arrayBuffer())) ===
            digest(afterPhoto),
        'AFTER_PHOTO_READBACK',
      );
      denied(
        await call(outside, 'media_read', media),
        'not_found',
        'AFTER_PHOTO_ISOLATION',
      );
      console.log(
        'PASS signed staff resolution photo, byte-for-byte download and village isolation',
      );
      const feedback = await act(owner, 'feedback_create', {
        issue_id: id,
        resolution_id: resolved.resolution_id,
        decision: 'confirmed',
        rating: 5,
        comment: null,
      });
      await act(staff, 'admin_feedback_decide', {
        feedback_id: feedback.feedback_id,
        issue_id: id,
        expected_version: resolved.version,
        decision: 'accepted',
        reason: 'Verified',
      });
      const visible = async (actor) => {
        const { count, error } = await actor.client
          .from('notifications')
          .select('id', { count: 'exact', head: true })
          .eq('user_id', owner.id)
          .eq('issue_id', id);
        if (error) throw new Error();
        return count;
      };
      const failures = await checkAll([
        [
          'REWARD_BALANCE',
          async () => (await act(owner, 'rewards_get', {})).points === 12,
        ],
        ['REALTIME_SUBSCRIPTION_READY', () => joined],
        [
          'REALTIME_PUBLICATION',
          () =>
            sql(
              "select exists(select from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='notifications')",
            ) === 't',
        ],
        [
          'REALTIME_LOGICAL_REPLICATION',
          () => sql('show wal_level') === 'logical',
        ],
        [
          'REALTIME_RECIPIENT_ROWS',
          () =>
            Number(
              sql(
                "select count(*) from public.notifications where user_id='" +
                  owner.id +
                  "' and issue_id='" +
                  id +
                  "'",
              ),
            ) > 0,
        ],
        ['REALTIME_OWNER_SELECT', async () => (await visible(owner)) > 0],
        [
          'REALTIME_OTHER_VILLAGE_DENIED',
          async () => (await visible(outside)) === 0,
        ],
        [
          'REALTIME_DELIVERY',
          async () => {
            for (let i = 0; joined && i < 30 && !observed; i++)
              await sleep(500);
            console.log(
              'Realtime callback count',
              eventCount,
              'server error observed',
              streamError,
            );
            return observed;
          },
        ],
      ]);
      failures.push(...dashboardFailures);
      requireThat(!failures.length, failures.join(','));
      console.log(
        'PASS signed-in complaint lifecycle, feedback, rewards, escalation, Realtime and village isolation',
      );
    } finally {
      await owner.client.removeChannel(channel);
    }
    return;
  }
  const reserve = async (mime, size, operationId) => {
    const data = good(
      await call(
        owner,
        'upload_reserve',
        {
          purpose: 'report',
          mime_type: mime,
          byte_size: size,
        },
        operationId,
      ),
      'RESERVATION_FAILED',
    );
    requireThat(
      uuid.test(data.media_id) && data.upload_token && data.storage_path,
      'RESERVATION_SHAPE',
    );
    return data;
  };
  const upload = (reservation, bytes, mime, options = {}) =>
    anonymous.uploadToSignedUrl(
      options.path ?? reservation.storage_path,
      options.token ?? reservation.upload_token,
      blob(bytes, mime),
      { contentType: mime, upsert: options.upsert ?? false },
    );
  const attach = (reservation, id, actor = owner) =>
    call(actor, 'report_create', reportPayload(reservation.media_id), id);
  const sign = (actor, reservation) =>
    call(actor, 'media_read', { media_id: reservation.media_id });
  async function verifyDownload(actor, reservation, bytes) {
    const signed = good(await sign(actor, reservation), 'SIGNED_READ_FAILED');
    const response = await localFetch(localSignedDownload(signed.url));
    requireThat(
      response.ok &&
        digest(Buffer.from(await response.arrayBuffer())) === digest(bytes),
      'SIGNED_DOWNLOAD_DIGEST',
    );
    return signed;
  }

  const textControl = await call(owner, 'report_create', reportPayload());
  if (textControl.status === 200 && textControl.body?.ok) {
    console.log('PASS text-only report transaction control');
  } else {
    console.error(`FAIL text-only control: ${reportFailure(textControl)}`);
  }

  async function codecFixture(label, mime, bytes) {
    try {
      const item = await reserve(mime, bytes.length);
      requireThat(
        !(await upload(item, bytes, mime)).error,
        'SIGNED_UPLOAD_FAILED',
      );
      const result = await attach(item);
      if (result.status !== 200 || result.body?.ok !== true) {
        console.error(`FAIL ${label}: ${reportFailure(result)}`);
        // Check the stored object independently with the local service client.
        const stored = await admin.storage
          .from(bucket)
          .download(item.storage_path);
        const matches =
          !stored.error &&
          stored.data?.type === mime &&
          stored.data?.size === bytes.length &&
          digest(Buffer.from(await stored.data.arrayBuffer())) ===
            digest(bytes);
        console.log(
          `${matches ? 'PASS' : 'FAIL'} ${label}: STORAGE_FIXTURE_MATCH`,
        );
        return null;
      }
      console.log(`PASS actual Edge decode and attachment: ${label}`);
      return { item, mime, bytes };
    } catch (error) {
      console.error(
        `FAIL ${label}: ${error instanceof IntegrationFailure ? error.message : 'FIXTURE_OR_STORAGE_SETUP'}`,
      );
      return null;
    }
  }

  // Require actual Edge decode of every primary format before the remaining matrix.
  const approved = [];
  for (const mime of Object.keys(images)) {
    const result = await codecFixture(mime, mime, fixture(mime));
    if (result) approved.push(result);
  }
  if (approved.length !== 3) {
    await codecFixture('RGBA8 PNG control', png, rgbaControl);
  }
  requireThat(approved.length === 3, 'EDGE_CODEC_MATRIX');
  requireThat(
    textControl.status === 200 && textControl.body?.ok,
    'TEXT_ONLY_REPORT_CONTROL',
  );

  for (const { item, bytes } of approved)
    await verifyDownload(owner, item, bytes);
  const { item, bytes, mime } = approved[0];
  await verifyDownload(staff, item, bytes);
  for (const actor of [peer, outside])
    denied(await sign(actor, item), 'not_found', 'SCOPED_MEDIA_READ');
  denied(await sign(unenrolled, item), 'forbidden', 'UNENROLLED_MEDIA_READ');
  for (const storage of [anonymous, owner.storage, outside.storage]) {
    storageDenied(
      await storage.download(item.storage_path),
      'DIRECT_PRIVATE_READ',
    );
  }
  if (process.env.STAGE4_CODEC_SMOKE_ONLY === 'true') {
    console.log(
      'PASS packaging smoke: all codecs and private signed downloads',
    );
    return;
  }
  const replacement = Buffer.from(bytes);
  replacement[replacement.length - 1] ^= 1;
  for (const upsert of [false, true]) {
    storageDenied(
      await upload(item, replacement, mime, { upsert }),
      'SIGNED_OVERWRITE',
    );
  }
  await verifyDownload(owner, item, bytes);
  console.log(
    'PASS signed downloads, private read restrictions, and overwrite protection',
  );

  const pending = await reserve(mime, bytes.length);
  const wrong = pending.storage_path.replace(pending.media_id, randomUUID());
  storageDenied(
    await upload(pending, bytes, mime, { path: wrong }),
    'WRONG_PATH',
  );
  storageDenied(
    await upload(pending, bytes, mime, { token: 'invalid-token' }),
    'TAMPERED_TOKEN',
  );
  storageDenied(
    await upload(pending, bytes, mime, { token: '' }),
    'MISSING_TOKEN',
  );
  for (const storage of [anonymous, owner.storage]) {
    storageDenied(
      await storage.upload(pending.storage_path, blob(bytes, mime)),
      'DIRECT_PRIVATE_WRITE',
    );
  }
  requireThat(
    !(await upload(pending, bytes, mime)).error,
    'FOLLOWUP_SIGNED_UPLOAD',
  );
  for (const actor of [peer, outside])
    denied(
      await attach(pending, randomUUID(), actor),
      'invalid_media',
      'NONOWNER_ATTACHMENT',
    );
  denied(
    await attach(pending, randomUUID(), unenrolled),
    'forbidden',
    'UNENROLLED_ATTACHMENT',
  );
  console.log('PASS upload capability and attachment ownership');

  const totals = () =>
    sql(`select count(*) from public.reports;
    select count(*) from public.issues;
    select count(*) from public.media where state='attached';
    select count(*) from public.request_receipts where action='report_create';`);
  const before = totals();
  const oversized = Buffer.alloc(5 * 1024 * 1024 + 1);
  const largeSlot = await reserve(jpg, bytes.length);
  storageDenied(
    await upload(largeSlot, oversized, jpg),
    'OVERSIZED_STORAGE_UPLOAD',
  );
  denied(
    await call(owner, 'upload_reserve', {
      purpose: 'report',
      mime_type: jpg,
      byte_size: oversized.length,
    }),
    'invalid_request',
    'OVERSIZED_RESERVATION',
  );
  const overDimensions = fixture(png);
  overDimensions.writeUInt32BE(4097, 16);
  const overPixels = fixture(png);
  overPixels.writeUInt32BE(2500, 16);
  overPixels.writeUInt32BE(2500, 20);
  const damaged = fixture(jpg);
  damaged[damaged.indexOf(Buffer.from([255, 192])) + 11] = 0;
  for (const [content, type, size] of [
    [fixture(jpg).subarray(0, -3), jpg],
    [damaged, jpg],
    [fixture(png), jpg],
    [fixture(jpg), jpg, fixture(jpg).length + 1],
    [overDimensions, png],
    [overPixels, png],
  ]) {
    const slot = await reserve(type, size ?? content.length);
    requireThat(
      !(await upload(slot, content, type)).error,
      'INVALID_FIXTURE_STORAGE_SETUP',
    );
    denied(await attach(slot), 'invalid_media', 'INVALID_IMAGE_ACCEPTED');
    requireThat(
      sql(`select state from public.media where id='${slot.media_id}'`) ===
        'reserved',
      'FAILED_ATTACHMENT_CONSUMED',
    );
  }
  requireThat(totals() === before, 'INVALID_IMAGES_CHANGED_DOMAIN');
  console.log(
    'PASS invalid media leaves no reports, issues, attachments or receipts',
  );

  const reservationRequest = randomUUID();
  const expired = await reserve(mime, bytes.length, reservationRequest);
  requireThat(
    !(await upload(expired, bytes, mime)).error,
    'EXPIRED_RESERVATION_FIXTURE_UPLOAD',
  );
  sql(`update public.media set created_at=now()-interval '2 hours', expires_at=now()-interval '1 hour'
    where id='${expired.media_id}';`);
  denied(
    await call(
      owner,
      'upload_reserve',
      {
        purpose: 'report',
        mime_type: mime,
        byte_size: bytes.length,
      },
      reservationRequest,
    ),
    'request_conflict',
    'EXPIRED_RESERVATION_REISSUED',
  );
  denied(
    await attach(expired),
    'invalid_media',
    'EXPIRED_RESERVATION_ATTACHED',
  );

  const concurrent = await Promise.all([
    attach(pending, randomUUID()),
    attach(pending, randomUUID()),
  ]);
  const winners = concurrent.filter(
    (result) => result.status === 200 && result.body?.ok,
  );
  requireThat(winners.length === 1, 'CONCURRENT_WINNER_COUNT');
  const loser = concurrent.find((result) => result !== winners[0]);
  requireThat(
    (loser.status === 400 && loser.body?.error?.code === 'invalid_media') ||
      (loser.status === 503 && loser.body?.error?.code === 'unavailable'),
    'CONCURRENT_LOSER_STATUS',
  );
  const expected = before
    .split('\n')
    .map((value) => String(Number(value) + 1))
    .join('\n');
  requireThat(totals() === expected, 'CONCURRENT_DUPLICATE_ROWS');

  const retrySlot = await reserve(mime, bytes.length);
  requireThat(
    !(await upload(retrySlot, bytes, mime)).error,
    'RETRY_FIXTURE_UPLOAD',
  );
  const sameId = randomUUID();
  const first = good(
    await attach(retrySlot, sameId),
    'IDEMPOTENT_INITIAL_REPORT',
  );
  const second = good(
    await attach(retrySlot, sameId),
    'IDEMPOTENT_RETRY_REPORT',
  );
  requireThat(
    first.report_id === second.report_id &&
      first.issue_id === second.issue_id &&
      first.reference === second.reference &&
      first.issue_reference === second.issue_reference,
    'IDEMPOTENT_RECEIPT_CHANGED',
  );
  const afterRetry = expected
    .split('\n')
    .map((value) => String(Number(value) + 1))
    .join('\n');
  requireThat(totals() === afterRetry, 'IDEMPOTENT_DUPLICATE_ROWS');
  console.log(
    'PASS reservation expiry, concurrent attachment and identical retry',
  );

  const issueId = first.issue_id;
  requireThat(uuid.test(issueId), 'ISSUE_ID_SHAPE');
  const teams = sql(`select r.team_id from public.routing_rules r
    join public.villages v on v.id=r.village_id where v.code='DEMO-A' and r.category='roads';`);
  requireThat(uuid.test(teams), 'FICTIONAL_ROUTING_RULE');
  requireThat(
    sql(`select count(*) from public.issue_events where issue_id='${issueId}'
    and internal_note like '%${teams}%';`) === '1',
    'CATEGORY_ROUTING_EVENT',
  );
  const review = {
    issue_id: issueId,
    expected_version: 1,
    category: 'roads',
    public_summary: 'Fictional road complaint',
    public_visible: true,
    verified_severity: 3,
    official_priority: 'high',
    reason: 'Fictional staff review',
  };
  denied(
    await call(peer, 'admin_review', review),
    'forbidden',
    'RESIDENT_STAFF_ACTION',
  );
  denied(
    await call(outside, 'admin_review', review),
    'not_found',
    'CROSS_VILLAGE_STAFF_ACTION',
  );
  const reviewed = good(
    await call(staff, 'admin_review', review),
    'STAFF_REVIEW',
  );
  requireThat(
    reviewed.status === 'under_review' && reviewed.version === 2,
    'STAFF_REVIEW_STATE',
  );
  const assignment = {
    issue_id: issueId,
    expected_version: 2,
    team_id: teams,
    user_id: null,
  };
  const assigned = good(
    await call(staff, 'admin_assign', assignment),
    'STAFF_ASSIGNMENT',
  );
  requireThat(
    assigned.status === 'assigned' && assigned.version === 3,
    'STAFF_ASSIGNMENT_STATE',
  );
  denied(
    await call(staff, 'admin_assign', assignment),
    'stale_version',
    'STALE_STAFF_ASSIGNMENT',
  );
  const progressed = good(
    await call(staff, 'admin_transition', {
      issue_id: issueId,
      expected_version: 3,
      to_status: 'in_progress',
      reason: 'Fictional work started',
    }),
    'STAFF_TRANSITION',
  );
  requireThat(
    progressed.status === 'in_progress' && progressed.version === 4,
    'STAFF_TRANSITION_STATE',
  );
  console.log(
    'PASS complaint routing, staff review, assignment and status management',
  );

  const signed = await verifyDownload(staff, item, bytes);
  const tokenSlot = await reserve(mime, bytes.length);
  const encoded = tokenSlot.upload_token.split('.')[1];
  const uploadMs =
    JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')).exp * 1000;
  const downloadMs = Date.parse(signed.expires_at);
  const now = Date.now();
  requireThat(
    uploadMs - now > 7_100_000 && uploadMs - now <= 7_210_000,
    'UPLOAD_TTL',
  );
  requireThat(
    Number.isFinite(downloadMs) &&
      downloadMs <= now + 300_000 &&
      downloadMs > now,
    'DOWNLOAD_TTL',
  );
  await sleep(downloadMs - Date.now() + 5_000);
  const stale = await localFetch(localSignedDownload(signed.url));
  requireThat([400, 401, 403, 404].includes(stale.status), 'EXPIRED_DOWNLOAD');
  await verifyDownload(staff, item, bytes);
  console.log('PASS signed download expiry and renewal');
  await sleep(uploadMs - Date.now() + 5_000);
  storageDenied(await upload(tokenSlot, bytes, mime), 'EXPIRED_UPLOAD_TOKEN');
  requireThat(
    sql(`select count(*) from storage.objects where bucket_id='issue-media'
    and name=(select storage_path from public.media where id='${tokenSlot.media_id}')`) ===
      '0',
    'EXPIRED_TOKEN_WROTE_OBJECT',
  );
  console.log('PASS real two-hour signed upload expiry');
}

try {
  await main();
} catch (error) {
  // Native SDK, HTTP and SQL errors may contain secrets. Emit only fixed assertion codes.
  console.error(
    error instanceof IntegrationFailure
      ? `FAIL ${error.message}`
      : 'FAIL LOCAL_INTEGRATION_ERROR',
  );
  process.exitCode = 1;
}
