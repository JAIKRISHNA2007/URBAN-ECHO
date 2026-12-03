import assert from 'node:assert/strict';
import test from 'node:test';
import { deliver } from './fcm-worker.mjs';
test('FCM HTTP v1 sends a refresh signal without private payloads', async () => {
  assert.equal(
    await deliver('fixture', 'example', 'test-device', async (url, init) => {
      assert.equal(
        url,
        'https://fcm.googleapis.com/v1/projects/fixture/messages:send',
      );
      assert.equal(init.redirect, 'error');
      assert.deepEqual(JSON.parse(init.body).message, {
        token: 'test-device',
        data: { kind: 'refresh_notifications' },
        webpush: { headers: { TTL: '120' } },
      });
      return new Response('{}');
    }),
    'sent',
  );
});
test('FCM handles invalid tokens, rate limits and unauthorized sender safely', async () => {
  const send =
    (status, body = {}) =>
    async () =>
      Response.json(body, { status });
  assert.equal(
    await deliver(
      'fixture',
      'example',
      'test-device',
      send(404, {
        error: {
          details: [
            {
              '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError',
              errorCode: 'UNREGISTERED',
            },
          ],
        },
      }),
    ),
    'unregistered',
  );
  assert.equal(
    await deliver('fixture', 'example', 'test-device', send(429)),
    'retry',
  );
  await assert.rejects(deliver('fixture', 'example', 'test-device', send(403)));
});
