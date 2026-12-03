// Trusted scheduled process. Browser clients must never receive either credential.
import { createSign } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';

const oauth = 'https://oauth2.googleapis.com/token';
async function authorize(account) {
  const now = Math.floor(Date.now() / 1000);
  const encode = (value) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned =
    encode({ alg: 'RS256', typ: 'JWT' }) +
    '.' +
    encode({
      iss: account.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: oauth,
      iat: now,
      exp: now + 900,
    });
  const signature = createSign('RSA-SHA256')
    .update(unsigned)
    .sign(account.private_key, 'base64url');
  const response = await fetch(oauth, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: unsigned + '.' + signature,
    }),
  });
  if (!response.ok) throw new Error('FCM authorization failed');
  const { access_token } = await response.json();
  if (typeof access_token !== 'string' || !access_token)
    throw new Error('Invalid OAuth response');
  return access_token;
}

export async function deliver(project, bearer, token, send = fetch) {
  // The device learns only that it should refresh its own authenticated inbox.
  const response = await send(
    'https://fcm.googleapis.com/v1/projects/' +
      encodeURIComponent(project) +
      '/messages:send',
    {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      headers: {
        authorization: 'Bearer ' + bearer,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        message: {
          token,
          data: { kind: 'refresh_notifications' },
          webpush: { headers: { TTL: '120' } },
        },
      }),
    },
  );
  if (response.ok) return 'sent';
  if (response.status === 429 || response.status >= 500) return 'retry';
  const body = await response.json().catch(() => ({}));
  if (
    body.error?.details?.some(
      (d) =>
        d['@type'] === 'type.googleapis.com/google.firebase.fcm.v1.FcmError' &&
        d.errorCode === 'UNREGISTERED',
    )
  )
    return 'unregistered';
  if (response.status === 401 || response.status === 403)
    throw new Error('FCM sender permission denied');
  return 'failed';
}

async function main() {
  const account = JSON.parse(process.env.FCM_SERVICE_ACCOUNT_JSON);
  const db = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
  const bearer = await authorize(account);
  for (let index = 0; index < 25; index++) {
    const claim = await db.rpc('civic_claim_push');
    if (claim.error) throw new Error('Push claim failed');
    const job = claim.data[0];
    if (!job) break;
    const outcome = await deliver(account.project_id, bearer, job.token);
    const done = await db.rpc('civic_finish_push', {
      job_id: job.job_id,
      attempt: job.attempt,
      outcome,
    });
    if (done.error) throw new Error('Push completion failed');
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch(() => {
    console.error(
      'Push worker stopped. Check sender authorization, database access and service availability.',
    );
    process.exitCode = 1;
  });
}
