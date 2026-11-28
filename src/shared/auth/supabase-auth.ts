import type { Session, SupabaseClient } from '@supabase/supabase-js';

import { createLiveApiClient } from '@/shared/api/client';
import type { ActionPayload, ApiResult, Me } from '@/shared/contracts';

import type { AuthPort, AuthSnapshot } from './types';

export interface SupabaseAuthPort extends AuthPort {
  subscribe(listener: () => void): () => void;
  refresh(): Promise<void>;
  register(email: string, password: string): Promise<void>;
  signIn(email: string, password: string): Promise<void>;
  joinVillage(
    payload: ActionPayload<'join_village'>,
    requestId: string,
  ): Promise<ApiResult<Me>>;
  updateProfile(
    payload: ActionPayload<'profile_update'>,
    requestId: string,
  ): Promise<ApiResult<Me>>;
  dispose(): void;
}

export function createSupabaseAuthPort(
  client: SupabaseClient,
): SupabaseAuthPort {
  const api = createLiveApiClient(client);
  const listeners = new Set<() => void>();
  let snapshot: AuthSnapshot = {
    session: null,
    user: null,
    currentUser: null,
    loading: true,
  };
  let revision = 0;
  let disposed = false;

  function publish(next: AuthSnapshot) {
    if (disposed) return;
    snapshot = next;
    for (const listener of listeners) listener();
  }

  async function loadCurrentUser(session: Session, started: number) {
    try {
      const result = await api.invoke('me', {});
      if (revision !== started) return;
      publish({
        ...snapshot,
        currentUser:
          result.ok && result.data.user_id === session.user.id
            ? result.data
            : null,
        loading: false,
      });
    } catch {
      if (revision === started) {
        publish({
          session,
          user: session.user,
          currentUser: null,
          loading: false,
        });
      }
    }
  }

  function setSession(session: Session | null) {
    const started = ++revision;
    publish({
      session,
      user: session?.user ?? null,
      currentUser: null,
      loading: session !== null,
    });
    if (session) {
      // Leave the SDK's Auth callback before issuing an authenticated request.
      setTimeout(() => {
        if (!disposed && revision === started)
          void loadCurrentUser(session, started);
      }, 0);
    }
  }

  const {
    data: { subscription },
  } = client.auth.onAuthStateChange((_event, session) => {
    setSession(session);
  });

  async function refresh() {
    const session = snapshot.session;
    if (!session || disposed) return;
    await loadCurrentUser(session, ++revision);
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh,
    async register(email, password) {
      const { data, error } = await client.auth.signUp({
        email: email.trim(),
        password,
      });
      if (error || !data.session) throw new Error('errors.registration_failed');
    },
    async signIn(email, password) {
      const { error } = await client.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (error) throw new Error('errors.sign_in_failed');
    },
    async signOut() {
      const { error } = await client.auth.signOut({ scope: 'local' });
      if (error) throw new Error('errors.sign_out_failed');
      setSession(null);
    },
    async joinVillage(payload, requestId) {
      const userId = snapshot.user?.id;
      const result = await api.invoke('join_village', payload, { requestId });
      if (result.ok && snapshot.user?.id === userId) await refresh();
      return result;
    },
    async updateProfile(payload, requestId) {
      const userId = snapshot.user?.id;
      const result = await api.invoke('profile_update', payload, { requestId });
      if (result.ok && snapshot.user?.id === userId) await refresh();
      return result;
    },
    dispose() {
      disposed = true;
      revision++;
      subscription.unsubscribe();
      listeners.clear();
    },
  };
}
