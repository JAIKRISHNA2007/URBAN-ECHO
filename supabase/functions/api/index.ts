import { createClient } from 'npm:@supabase/supabase-js@2.119.2';

import { operations, createApiHandler } from './handler.ts';
import { createReportActions } from './report-actions.ts';
import { createUserVerifier } from './verify-user.ts';

function required(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

const url = required('SUPABASE_URL');
const target = new URL(url);
const localDiagnostics =
  Deno.env.get('CIVIC_LOCAL_MEDIA_DIAGNOSTICS') === 'true' &&
  target.protocol === 'http:' &&
  ['127.0.0.1', 'localhost', 'kong', 'supabase_kong_urban-echo-local'].includes(
    target.hostname,
  );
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

const storage = db.storage.from('issue-media');
const reportActions = createReportActions(
  async (input) => {
    if (
      input.action_name === 'admin_resolve' ||
      input.action_name === 'resolution_media_prepare'
    ) {
      const {
        actor_id,
        action_name,
        operation_id,
        payload_hash,
        verified_media,
      } = input;
      const { data, error } = await db.rpc('civic_operations', {
        actor_id,
        action_name,
        operation_id,
        payload_hash,
        input: input.input,
        verified_media,
      });
      if (error) throw error;
      return data;
    }
    const { data, error } = await db.rpc('civic_report_action', input);
    if (error) throw error;
    return data;
  },
  {
    async download(path) {
      const { data, error } = await storage.download(path, undefined, {
        signal: AbortSignal.timeout(10_000),
      });
      if (
        error &&
        !['400', '404'].includes(
          String('statusCode' in error ? error.statusCode : ''),
        )
      )
        throw error;
      return data;
    },
    async signUpload(path) {
      const { data, error } = await storage.createSignedUploadUrl(path, {
        upsert: false,
      });
      if (
        error &&
        !['400', '409'].includes(
          String('statusCode' in error ? error.statusCode : ''),
        )
      )
        throw error;
      return data?.token ?? null;
    },
    async signRead(path, seconds) {
      const { data, error } = await storage.createSignedUrl(path, seconds);
      if (
        error &&
        !['400', '404'].includes(
          String('statusCode' in error ? error.statusCode : ''),
        )
      )
        throw error;
      return data?.signedUrl ?? null;
    },
  },
  Deno.env.get('AI_ENABLED') === 'true',
);

Deno.serve(
  createApiHandler({
    origins,
    localDiagnostics,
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
    async run(input, trace) {
      if (
        ['push_register', 'push_unregister', 'rewards_get'].includes(
          input.action_name,
        )
      ) {
        const { data, error } = await db.rpc('civic_engagement', input);
        if (error) throw error;
        return data;
      }
      if (operations.some((action) => action === input.action_name)) {
        const { data, error } = await db.rpc('civic_operations', input);
        if (error) throw error;
        return data;
      }
      if (
        ![
          'me',
          'join_village',
          'profile_update',
          'admin_staff_list',
          'admin_membership_set',
        ].includes(input.action_name)
      ) {
        return reportActions(input, trace);
      }
      const { data, error } = await db.rpc('civic_auth_action', input);
      if (error) throw error;
      return data;
    },
  }),
);
