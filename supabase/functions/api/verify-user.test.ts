import assert from 'node:assert/strict';

import { createUserVerifier } from './verify-user.ts';

const user = {
  id: '10000000-0000-4000-8000-000000000001',
  email_confirmed_at: '2026-11-28T00:00:00Z',
  is_anonymous: false,
};

Deno.test(
  'server-validated auto-confirmed accounts can use the Edge API',
  async () => {
    const verify = createUserVerifier(async (token) => {
      assert.equal(token, 'fictional-session-token');
      return { data: { user }, error: null };
    });
    assert.equal(await verify('fictional-session-token'), user.id);
  },
);

Deno.test(
  'invalid tokens, unconfirmed accounts, and anonymous accounts are rejected',
  async () => {
    const token = 'fictional-session-token';
    for (const result of [
      { data: { user: null }, error: { status: 401 } },
      { data: { user: { id: user.id } }, error: null },
      { data: { user: { ...user, is_anonymous: true } }, error: null },
    ]) {
      assert.equal(await createUserVerifier(async () => result)(token), null);
    }
  },
);

Deno.test(
  'temporary Auth failures propagate for the API to handle as unavailable',
  async () => {
    const failure = new Error('Auth unavailable');
    const verify = createUserVerifier(async () => {
      throw failure;
    });
    await assert.rejects(() => verify('fictional-session-token'), failure);
  },
);
