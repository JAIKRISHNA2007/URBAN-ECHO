import { z } from 'zod';

import type { ActionInput, ReportTrace } from './handler.ts';
import { isValidImage, maxImageBytes } from './image-validation.ts';

type InternalAction = Omit<ActionInput, 'action_name'> & {
  action_name:
    | ActionInput['action_name']
    | 'report_media_prepare'
    | 'resolution_media_prepare';
  verified_media?: Record<string, string>;
  ai_enabled?: boolean;
};

interface BlobStore {
  download(path: string): Promise<Blob | null>;
  signUpload(path: string): Promise<string | null>;
  signRead(path: string, seconds: number): Promise<string | null>;
}

const storagePath = z
  .string()
  .regex(/^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(jpg|png|webp)$/);
const reservation = z.object({
  media_id: z.uuid(),
  storage_path: storagePath,
  expires_at: z.iso.datetime({ offset: true }),
});
const mediaItem = z.object({
  media_id: z.uuid(),
  storage_path: storagePath,
  mime_type: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  byte_size: z.number().int().positive().max(maxImageBytes),
});
const preparation = z.union([
  z.object({ receipt: z.record(z.string(), z.unknown()) }),
  z.object({ media: z.array(mediaItem).max(3) }),
]);

function unpack(result: unknown): { error: string } | { data: unknown } {
  return z
    .union([z.object({ error: z.string() }), z.object({ data: z.unknown() })])
    .parse(result);
}

export function createReportActions(
  call: (input: InternalAction) => Promise<unknown>,
  storage: BlobStore,
  aiEnabled = false,
) {
  let validatingMedia = false;
  return async (input: ActionInput, trace?: ReportTrace): Promise<unknown> => {
    if (
      input.action_name === 'report_create' ||
      input.action_name === 'admin_resolve'
    ) {
      if (
        !Array.isArray(input.input.media_ids) ||
        !input.input.media_ids.length
      ) {
        trace?.('attachment-rpc');
        return call({ ...input, ai_enabled: aiEnabled });
      }
      trace?.(
        input.action_name === 'admin_resolve'
          ? 'resolution-media-prepare'
          : 'reservation-rpc',
      );
      const prepared = unpack(
        await call({
          ...input,
          action_name:
            input.action_name === 'admin_resolve'
              ? 'resolution_media_prepare'
              : 'report_media_prepare',
        }),
      );
      if ('error' in prepared) return prepared;

      const files = preparation.parse(prepared.data);
      if ('receipt' in files) return { data: files.receipt };
      const verified: Record<string, string> = {};
      // At most one request buffers and decodes evidence per Edge isolate.
      if (validatingMedia) return { error: 'unavailable' };
      validatingMedia = true;
      try {
        for (const file of files.media) {
          trace?.('storage-download');
          const blob = await storage.download(file.storage_path);
          if (
            !blob ||
            blob.size !== file.byte_size ||
            blob.type !== file.mime_type
          ) {
            return { error: 'invalid_media' };
          }
          const bytes = new Uint8Array(await blob.arrayBuffer());
          trace?.('image-preflight');
          if (
            !(await isValidImage(bytes, file.mime_type, () =>
              trace?.('wasm-decoder'),
            ))
          )
            return { error: 'invalid_media' };
          trace?.('media-digest');
          const digest = await crypto.subtle.digest('SHA-256', bytes);
          verified[file.media_id] = Array.from(new Uint8Array(digest), (byte) =>
            byte.toString(16).padStart(2, '0'),
          ).join('');
        }
      } finally {
        validatingMedia = false;
      }
      trace?.('attachment-rpc');
      return call({
        ...input,
        verified_media: verified,
        ai_enabled: aiEnabled,
      });
    }

    const result = unpack(await call(input));
    if ('error' in result) return result;

    if (input.action_name === 'upload_reserve') {
      const reserved = reservation.parse(result.data);
      const expiresAt = Date.now() + 2 * 60 * 60 * 1000;
      // Supabase fixes the token lifetime. Leave headroom for the signing call.
      if (Date.parse(reserved.expires_at) < expiresAt + 60_000)
        return { error: 'request_conflict' };
      const token = await storage.signUpload(reserved.storage_path);
      if (!token) return { error: 'request_conflict' };
      return {
        data: {
          ...reserved,
          expires_at: new Date(expiresAt).toISOString(),
          upload_token: token,
        },
      };
    }
    if (input.action_name === 'media_read') {
      const { storage_path } = z
        .object({ storage_path: storagePath })
        .parse(result.data);
      const ttl = 300;
      const expiresAt = new Date(Date.now() + ttl * 1000).toISOString();
      const url = await storage.signRead(storage_path, ttl);
      if (!url) return { error: 'not_found' };
      return { data: { url, expires_at: expiresAt } };
    }
    return result;
  };
}
