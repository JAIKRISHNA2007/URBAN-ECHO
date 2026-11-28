import type { Session, SupabaseClient } from '@supabase/supabase-js';
import { expect, it, vi } from 'vitest';

import { createSupabaseAuthPort } from './supabase-auth';

const userId = '10000000-0000-4000-8000-000000000001';
const session = {
  user: { id: userId, email_confirmed_at: '2026-11-28T00:00:00Z' },
} as Session;

function setup() {
  let authEvent: ((event: string, next: Session | null) => void) | undefined;
  const unsubscribe = vi.fn();
  const invoke = vi.fn();
  const signUp = vi.fn(
    async (): Promise<{ data: { session: Session | null }; error: null }> => {
      authEvent?.('SIGNED_IN', session);
      return { data: { session }, error: null };
    },
  );
  const signInWithPassword = vi.fn().mockResolvedValue({ error: null });
  const signOut = vi.fn().mockResolvedValue({ error: null });

  const client = {
    auth: {
      onAuthStateChange(callback: typeof authEvent) {
        authEvent = callback;
        return { data: { subscription: { unsubscribe } } };
      },
      signUp,
      signInWithPassword,
      signOut,
    },
    functions: { invoke },
  } as unknown as SupabaseClient;

  return {
    port: createSupabaseAuthPort(client),
    emit: (next: Session | null) => authEvent?.('SIGNED_IN', next),
    signUp,
    signInWithPassword,
    signOut,
    unsubscribe,
    invoke,
  };
}

it('registers immediately and uses passwords without sending role metadata', async () => {
  const { port, signUp, signInWithPassword, signOut, unsubscribe } = setup();
  const password = 'fictional-test-password';

  await expect(
    port.register(' user@example.test ', password),
  ).resolves.toBeUndefined();
  expect(port.getSnapshot().session).toBe(session);
  expect(signUp).toHaveBeenCalledWith({
    email: 'user@example.test',
    password,
  });
  await port.signIn(' user@example.test ', password);
  expect(signInWithPassword).toHaveBeenCalledWith({
    email: 'user@example.test',
    password,
  });
  await port.signOut();
  expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
  port.dispose();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it('fails closed if signup returns no session', async () => {
  const { port, signUp, invoke } = setup();
  signUp.mockResolvedValueOnce({ data: { session: null }, error: null });
  await expect(
    port.register('user@example.test', 'fictional-test-password'),
  ).rejects.toThrow('errors.registration_failed');
  expect(port.getSnapshot().session).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
  port.dispose();
});

it('drops a pending membership response when the session ends', async () => {
  const { port, emit, invoke } = setup();
  let finish: ((value: unknown) => void) | undefined;
  invoke.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  emit(session);
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledOnce());
  expect(port.getSnapshot().loading).toBe(true);

  emit(null);
  finish?.({
    error: null,
    data: {
      ok: true,
      request_id: '20000000-0000-4000-8000-000000000001',
      data: {
        user_id: userId,
        display_name: 'Fictional',
        role: 'admin',
        village_id: null,
        village_name: null,
        language: 'en',
      },
    },
  });
  await Promise.resolve();
  expect(port.getSnapshot()).toEqual({
    session: null,
    user: null,
    currentUser: null,
    loading: false,
  });
  port.dispose();
});
