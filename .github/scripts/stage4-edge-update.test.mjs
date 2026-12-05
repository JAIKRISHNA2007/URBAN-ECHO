import assert from 'node:assert/strict';
import test from 'node:test';
import { assertArtifact, digest } from './stage4-edge-artifact.mjs';
import { send } from './stage4-edge-update.mjs';
import { readFileSync } from 'node:fs';

test('only the existing api receives one binary PATCH with JWT verification and no redirects', async () => {
  let calls = 0;
  const bytes = Buffer.from('fictional');
  await send(bytes, 'fixture', async (url, options) => {
    calls++;
    assert.equal(url.origin, 'https://api.supabase.com');
    assert.equal(
      url.pathname,
      '/v1/projects/ryhkgewtloifyohswxhk/functions/api',
    );
    assert.equal(url.searchParams.get('verify_jwt'), 'true');
    assert.equal(url.searchParams.get('ezbr_sha256'), digest);
    assert.ok(
      url.searchParams
        .get('entrypoint_path')
        .endsWith('/supabase/functions/api/index.ts'),
    );
    assert.equal(options.redirect, 'error');
    assert.equal(options.method, 'PATCH');
    assert.equal(
      options.headers['content-type'],
      'application/vnd.denoland.eszip',
    );
    assert.equal(options.body, bytes);
    return new Response('{}', { status: 200 });
  });
  assert.equal(calls, 1);
});
test('upload rejection reports only a safe status and does not retry or echo the body', async () => {
  for (const status of [401, 403, 404, 413, 429, 500]) {
    let calls = 0;
    await assert.rejects(
      send(Buffer.alloc(0), 'fixture', async () => {
        calls++;
        return new Response('private-provider-detail', { status });
      }),
      (e) =>
        e.message.startsWith('HTTP ' + status + ' ') &&
        !e.message.includes('private-provider-detail'),
    );
    assert.equal(calls, 1);
  }
});
test('rejects wrong digest even for an EZBR artifact of the expected size', () => {
  const body = Buffer.alloc(6248187);
  body.write('EZBR');
  assert.throws(() => assertArtifact(body), /artifact mismatch/);
});
test('recovery workflow uses only the recovery preflight and existing function update', () => {
  const yaml = readFileSync(
    new URL('../workflows/stage4-edge-recovery.yml', import.meta.url),
    'utf8',
  );
  assert.match(yaml, /stage4-production-preflight\.sh edge-recovery/);
  assert.match(yaml, /environment: civic-connect-stage4/);
  assert.doesNotMatch(
    yaml,
    /db push|functions deploy|migration (up|repair)|no-verify-jwt/,
  );
});

test('403 diagnostics disclose only the recognized permission, with a bounded response', async () => {
  for (const [payload, expected] of [
    [{ missing_permissions: ['edge_functions_write', 'private-detail'] }, true],
    [{ error: { missing_permissions: ['edge_functions_write'] } }, true],
    [{ message: 'edge_functions_write private-detail' }, false],
    [{ missing_permissions: 'edge_functions_write' }, false],
    [
      {
        missing_permissions: ['edge_functions_write'],
        message: 'x'.repeat(8192),
      },
      false,
    ],
  ]) {
    await assert.rejects(
      send(
        Buffer.alloc(0),
        'fixture',
        async () => new Response(JSON.stringify(payload), { status: 403 }),
      ),
      (e) =>
        e.message ===
        (expected
          ? 'HTTP 403 missing_permissions: edge_functions_write'
          : 'HTTP 403 write permission or project policy denied'),
    );
  }
});
