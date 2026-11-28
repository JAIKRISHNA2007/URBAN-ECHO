import { createClient } from 'npm:@supabase/supabase-js@2.119.2';

import { createApiHandler } from './handler.ts';
import { createUserVerifier } from './verify-user.ts';

function required(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

const url = required('SUPABASE_URL');
const options = {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
  },
};
const auth = createClient(url, required('SUPABASE_ANON_KEY'), options).auth;
const db = createClient(url, required('SUPABASE_SERVICE_ROLE_KEY'), options);

const secret = required('CIVIC_AUTH_HMAC_SECRET');
if (secret.length < 43)
  throw new Error(
    'CIVIC_AUTH_HMAC_SECRET must encode at least 32 random bytes',
  );
const encoder = new TextEncoder();
const key = await crypto.subtle.importKey(
  'raw',
  encoder.encode(secret),
  { name: 'HMAC', hash: 'SHA-256' },
  false,
  ['sign'],
);
const origins = new Set(
  required('CIVIC_ALLOWED_ORIGINS')
    .split(',')
    .map((value) => value.trim()),
);
for (const origin of origins) {
  const parsed = new URL(origin);
  if (
    parsed.origin !== origin ||
    !['http:', 'https:'].includes(parsed.protocol)
  ) {
    throw new Error('CIVIC_ALLOWED_ORIGINS must contain exact HTTP(S) origins');
  }
}

Deno.serve(
  createApiHandler({
    origins,
    verifyUser: createUserVerifier((token) => auth.getUser(token)),
    async sign(value) {
      const signature = await crypto.subtle.sign(
        'HMAC',
        key,
        encoder.encode(value),
      );
      return Array.from(new Uint8Array(signature), (byte) =>
        byte.toString(16).padStart(2, '0'),
      ).join('');
    },
    async run(input) {
      const { data, error } = await db.rpc('civic_auth_action', input);
      if (error) throw error;
      return data;
    },
  }),
);
