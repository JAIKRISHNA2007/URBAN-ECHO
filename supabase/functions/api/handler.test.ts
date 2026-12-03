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

Deno.test(
  'Stage 4 report requests require a JWT and canonicalize media IDs',
  async () => {
    const low = '30000000-0000-4000-8000-000000000001';
    const high = '30000000-0000-4000-8000-000000000002';
    const payload = {
      category: 'roads',
      description: 'Fictional road complaint',
      location: {
        lat: 12,
        lng: 80,
        accuracy_m: null,
        source: 'manual',
        landmark: null,
      },
      visibility: 'anonymous',
      media_ids: [high, low],
      user_severity: null,
      ai_consent: false,
      source_language: 'en',
    };
    const data = {
      report_id: requestId,
      reference: 'R-ABCDEF010203',
      issue_id: actor,
      issue_reference: 'I-ABCDEF010203',
      status: 'received',
      ai_status: 'disabled',
    };
    const { handler, calls } = setup({ data });
    assert.equal(
      (await handler(request('report_create', payload))).status,
      401,
    );
    const response = await handler(
      request('report_create', payload, 'verified'),
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      ok: true,
      request_id: requestId,
      data,
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].actor_id, actor);
    assert.deepEqual(calls[0].input.media_ids, [low, high]);
    assert.equal(calls[0].payload_hash, 'a'.repeat(64));
  },
);

Deno.test(
  'staff version conflicts preserve the v1 error envelope',
  async () => {
    const { handler } = setup({
      error: 'stale_version',
      detail: 'private database detail',
    });
    const response = await handler(
      request(
        'admin_transition',
        {
          issue_id: requestId,
          expected_version: 1,
          to_status: 'in_progress',
          reason: 'Started work',
        },
        'verified',
      ),
    );
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), {
      ok: false,
      request_id: requestId,
      error: {
        code: 'stale_version',
        message_key: 'errors.stale_version',
        retryable: false,
      },
    });
  },
);

Deno.test(
  'safe report stage appears only in opted-in failed responses',
  async () => {
    for (const localDiagnostics of [true, false]) {
      const handler = createApiHandler({
        origins: new Set([origin]),
        localDiagnostics,
        verifyUser: async (token) => (token === 'verified' ? actor : null),
        sign: async () => 'a'.repeat(64),
        async run(_input, trace) {
          trace('attachment-rpc');
          throw new Error('Private SQL detail');
        },
      });
      const payload = {
        category: 'roads',
        description: 'Fictional report for a test',
        location: {
          lat: 12.9,
          lng: 80,
          accuracy_m: null,
          source: 'manual',
          landmark: null,
        },
        visibility: 'anonymous',
        media_ids: [],
        user_severity: null,
        ai_consent: false,
        source_language: 'en',
      };
      for (const [input, token, status, stage] of [
        [payload, 'wrong', 401, 'authentication'],
        [{}, 'verified', 400, 'request-contract'],
        [payload, 'verified', 503, 'attachment-rpc'],
      ] as const) {
        const response = await handler(request('report_create', input, token));
        assert.equal(response.status, status);
        assert.equal(
          response.headers.get('x-civic-report-stage'),
          localDiagnostics ? stage : null,
        );
        assert.doesNotMatch(await response.text(), /Private SQL detail/);
      }
    }
  },
);

Deno.test(
  'photo resolution omits the optional exception and rejects an explicit null before RPC',
  async () => {
    const { handler, calls } = setup();
    const photo = {
      issue_id: actor,
      expected_version: 3,
      action_summary: 'Repaired',
      media_ids: [requestId],
    };
    const rejected = await handler(
      request(
        'admin_resolve',
        { ...photo, exception_reason: null },
        'verified',
      ),
    );
    assert.equal(rejected.status, 400);
    assert.equal((await rejected.json()).error.code, 'invalid_request');
    assert.equal(calls.length, 0);
    await handler(request('admin_resolve', photo, 'verified'));
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].input, photo);
  },
);

Deno.test(
  'resolution preparation diagnostics stay local and preserve authorization errors',
  async () => {
    for (const localDiagnostics of [true, false]) {
      const handler = createApiHandler({
        origins: new Set([origin]),
        localDiagnostics,
        verifyUser: async () => actor,
        sign: async () => 'a'.repeat(64),
        async run(_, trace) {
          trace('resolution-media-prepare');
          return { error: 'not_found' };
        },
      });
      const response = await handler(
        request(
          'admin_resolve',
          {
            issue_id: actor,
            expected_version: 3,
            action_summary: 'Repaired',
            media_ids: [requestId],
          },
          'verified',
        ),
      );
      assert.equal(response.status, 404);
      assert.equal((await response.json()).error.code, 'not_found');
      assert.equal(
        response.headers.get('x-civic-report-stage'),
        localDiagnostics ? 'resolution-media-prepare' : null,
      );
    }
  },
);
