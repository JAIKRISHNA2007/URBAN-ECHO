import type { SupabaseClient } from '@supabase/supabase-js';

import {
  actionContracts,
  resultSchema,
  type ActionData,
  type ActionName,
  type ActionPayload,
  type ApiResult,
} from '@/shared/contracts';
import { publicEnvironment } from '@/shared/config/env';

import { apiFailure } from './errors';
import { createBrowserSupabaseClient } from './supabase';

export interface InvokeOptions {
  requestId?: string;
}

export interface ApiClient {
  uploadEvidence?(file: File): Promise<string>;
  observeSession?(listener: (userId: string | null) => void): () => void;
  observeNotifications?(userId: string, invalidate: () => void): () => void;
  invoke<A extends ActionName>(
    action: A,
    payload: ActionPayload<A>,
    options?: InvokeOptions,
  ): Promise<ApiResult<ActionData<A>>>;
}

type MockHandler<A extends ActionName> = (
  payload: ActionPayload<A>,
  requestId: string,
) => Promise<ApiResult<ActionData<A>>> | ApiResult<ActionData<A>>;

export type MockHandlers = {
  [A in ActionName]?: MockHandler<A>;
};

function requestId(options?: InvokeOptions): string {
  return options?.requestId ?? crypto.randomUUID();
}

export function createMockApiClient(handlers: MockHandlers = {}): ApiClient {
  return {
    async invoke<A extends ActionName>(
      action: A,
      payload: ActionPayload<A>,
      options?: InvokeOptions,
    ): Promise<ApiResult<ActionData<A>>> {
      const currentRequestId = requestId(options);
      const handler = handlers[action] as MockHandler<A> | undefined;

      if (!handler) {
        return apiFailure(
          currentRequestId,
          'mock_not_configured',
          'errors.mock_not_configured',
          false,
        );
      }

      return handler(payload, currentRequestId);
    },
  };
}

export function createLiveApiClient(
  supabase: SupabaseClient | null,
): ApiClient {
  return {
    async uploadEvidence(file) {
      if (
        !supabase ||
        !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
        file.size < 1 ||
        file.size > 5000000
      )
        throw new Error('invalid_media');
      const result = await this.invoke('upload_reserve', {
        purpose: 'resolution',
        mime_type: file.type as 'image/png' | 'image/jpeg' | 'image/webp',
        byte_size: file.size,
      });
      if (!result.ok) throw new Error(result.error.code);
      const r = result.data;
      const { error } = await supabase.storage
        .from('issue-media')
        .uploadToSignedUrl(r.storage_path, r.upload_token, file, {
          upsert: false,
          contentType: file.type,
        });
      if (error) throw new Error('invalid_media');
      return r.media_id;
    },
    observeSession(listener) {
      if (!supabase) {
        listener(null);
        return () => {};
      }
      const { data } = supabase.auth.onAuthStateChange((_event, session) =>
        listener(session?.user.id ?? null),
      );
      return () => data.subscription.unsubscribe();
    },
    observeNotifications(userId, invalidate) {
      if (!supabase) return () => {};
      const channel = supabase.channel(
        'own-notifications-' + crypto.randomUUID(),
        { config: { postgres_changes_options: { wait: true } } },
      );
      for (const event of ['INSERT', 'UPDATE'] as const) {
        channel.on(
          'postgres_changes',
          {
            event,
            schema: 'public',
            table: 'notifications',
            filter: 'user_id=eq.' + userId,
          },
          invalidate,
        );
      }
      channel.subscribe((status) => {
        if (status === 'SUBSCRIBED') invalidate();
      });
      return () => {
        void supabase.removeChannel(channel);
      };
    },
    async invoke<A extends ActionName>(
      action: A,
      payload: ActionPayload<A>,
      options?: InvokeOptions,
    ): Promise<ApiResult<ActionData<A>>> {
      const currentRequestId = requestId(options);

      if (!supabase) {
        return apiFailure(
          currentRequestId,
          'configuration_missing',
          'errors.configuration_missing',
          false,
        );
      }

      const { data, error } = await supabase.functions.invoke('api', {
        body: {
          api_version: 1,
          action,
          request_id: currentRequestId,
          payload,
        },
      });

      if (error) {
        return apiFailure(
          currentRequestId,
          'gateway_error',
          'errors.gateway_error',
          true,
        );
      }

      const parsedResult = resultSchema(actionContracts[action].data).safeParse(
        data,
      );

      if (!parsedResult.success) {
        return apiFailure(
          currentRequestId,
          'invalid_response',
          'errors.invalid_response',
          false,
        );
      }

      return parsedResult.data as ApiResult<ActionData<A>>;
    },
  };
}

export function createConfiguredApiClient(): ApiClient {
  if (publicEnvironment.dataMode === 'mock') {
    return createMockApiClient();
  }

  return createLiveApiClient(createBrowserSupabaseClient(publicEnvironment));
}
