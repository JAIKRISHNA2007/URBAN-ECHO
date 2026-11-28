import assert from 'node:assert/strict';

import { createApiHandler, type ApiDependencies } from './handler.ts';

const actor = '10000000-0000-4000-8000-000000000001';
const requestId = '20000000-0000-4000-8000-000000000001';
const origin = 'https://example.test';

function request(
  action: string,
  payload: unknown,
  token?: string,
  from = origin,
) {
  return new Request('http://api.test', {
    method: 'POST',
    headers: {
      origin: from,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      api_version: 1,
      request_id: requestId,
      action,
      payload,
    }),
  });
}

function setup(response: unknown = { error: 'forbidden' }) {
  const calls: Parameters<ApiDependencies['run']>[0][] = [];
  const handler = createApiHandler({
    origins: new Set([origin]),
    verifyUser: async (token) => (token === 'verified' ? actor : null),
    sign: async () => 'a'.repeat(64),
    async run(input) {
      calls.push(input);
      return response;
    },
  });
  return { handler, calls };
}

Deno.test(
  'missing and invalid JWTs never reach database operations',
  async () => {
    const { handler, calls } = setup();
    for (const token of [undefined, 'expired']) {
      const response = await handler(request('me', {}, token));
      assert.equal(response.status, 401);
      assert.equal((await response.json()).request_id, requestId);
    }
    assert.equal(calls.length, 0);
  },
);

Deno.test('CORS matches exact origins', async () => {
  const { handler } = setup();
  const allowed = await handler(
    new Request('http://api.test', { method: 'OPTIONS', headers: { origin } }),
  );
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get('access-control-allow-origin'), origin);
  const rejected = await handler(
    request('me', {}, 'verified', 'https://example.test.invalid'),
  );
  assert.equal(rejected.status, 403);
  assert.equal(rejected.headers.get('access-control-allow-origin'), null);
});

Deno.test(
  'enrollment rejects a client role and passes only the verified actor and digest',
  async () => {
    const { handler, calls } = setup();
    const input = {
      enrollment_code: 'fictional-code',
      display_name: 'Fictional Resident',
      language: 'en',
    };
    assert.equal(
      (
        await handler(
          request('join_village', { ...input, role: 'admin' }, 'verified'),
        )
      ).status,
      400,
    );
    assert.equal(calls.length, 0);
    assert.equal(
      (await handler(request('join_village', input, 'verified'))).status,
      403,
    );
    assert.deepEqual(calls[0], {
      actor_id: actor,
      action_name: 'join_village',
      operation_id: requestId,
      input: {
        display_name: 'Fictional Resident',
        language: 'en',
        enrollment_digest: `hmac-sha256:${'a'.repeat(64)}`,
      },
      payload_hash: 'a'.repeat(64),
    });
  },
);

Deno.test(
  'denied and inaccessible actions use safe error envelopes',
  async () => {
    for (const [code, status] of [
      ['not_found', 404],
      ['rate_limited', 429],
      ['last_admin', 409],
    ] as const) {
      const { handler } = setup({
        error: code,
        detail: 'Internal provider detail',
      });
      const response = await handler(
        request(
          'admin_membership_set',
          { user_id: actor, role: 'staff', active: true },
          'verified',
        ),
      );
      assert.equal(response.status, status);
      assert.deepEqual(await response.json(), {
        ok: false,
        request_id: requestId,
        error: {
          code,
          message_key: `errors.${code}`,
          retryable: code === 'rate_limited',
        },
      });
    }
  },
);

Deno.test(
  'invalid backend responses and unsupported actions fail closed',
  async () => {
    const { handler, calls } = setup({ data: { unexpected: 'private data' } });
    assert.equal(
      (await handler(request('report_create', {}, 'verified'))).status,
      400,
    );
    assert.equal(calls.length, 0);
    const response = await handler(request('me', {}, 'verified'));
    assert.equal(response.status, 503);
    assert.equal((await response.text()).includes('private data'), false);
  },
);
