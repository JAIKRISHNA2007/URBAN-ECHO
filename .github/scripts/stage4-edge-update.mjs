// Single-function binary update, matching CLI v3.4.0 upsertBundledFunction.
// There is deliberately no source-bundle endpoint, create path, redirect or retry.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  assertArtifact,
  consolidatedDigest,
  digest,
} from './stage4-edge-artifact.mjs';

const ref = 'ryhkgewtloifyohswxhk';
export function updateUrl(consolidated = false) {
  const url = new URL(
    'https://api.supabase.com/v1/projects/' + ref + '/functions/api',
  );
  for (const [key, file] of [
    ['entrypoint_path', 'index.ts'],
    ['import_map_path', 'deno.json'],
  ])
    url.searchParams.set(
      key,
      pathToFileURL(resolve('supabase/functions/api', file)).href,
    );
  url.searchParams.set('verify_jwt', 'true');
  url.searchParams.set(
    'ezbr_sha256',
    consolidated ? consolidatedDigest : digest,
  );
  return url;
}
class UploadStatusError extends Error {}
// Only disclose the documented permission for this PATCH, never provider text.
async function missingWriteGrant(response) {
  const reader = response.body?.getReader();
  if (!reader) return false;
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 8192) {
        await reader.cancel();
        return false;
      }
      chunks.push(value);
    }
    const error = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return [error?.missing_permissions, error?.error?.missing_permissions].some(
      (names) => Array.isArray(names) && names.includes('edge_functions_write'),
    );
  } catch {
    return false;
  } finally {
    reader.releaseLock();
  }
}

export async function send(body, token, transport, consolidated = false) {
  const response = await transport(updateUrl(consolidated), {
    method: 'PATCH',
    redirect: 'error',
    signal: AbortSignal.timeout(90000),
    headers: {
      authorization: 'Bearer ' + token,
      'content-type': 'application/vnd.denoland.eszip',
    },
    body,
  });
  if (response.status !== 200) {
    const labels = {
      400: 'invalid bundle or metadata',
      401: 'token authentication rejected',
      403:
        response.status === 403 && (await missingWriteGrant(response))
          ? 'missing_permissions: edge_functions_write'
          : 'write permission or project policy denied',
      404: 'existing function or project unavailable',
      413: 'bundle size rejected',
      429: 'management API rate limited',
    };
    throw new UploadStatusError(
      'HTTP ' +
        response.status +
        ' ' +
        (labels[response.status] ?? 'management API update failed'),
    );
  }
  console.log(
    'Management API accepted the existing api binary update (HTTP 200).',
  );
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const body = readFileSync(process.argv[2]);
  const consolidated = process.argv[3] === 'consolidated';
  assertArtifact(body, consolidated);
  if (process.env.PROJECT !== ref || !process.env.SUPABASE_ACCESS_TOKEN)
    throw new Error('Project or credential precondition failed');
  try {
    await send(body, process.env.SUPABASE_ACCESS_TOKEN, fetch, consolidated);
  } catch (error) {
    console.error(
      '::error::' +
        (error instanceof UploadStatusError
          ? error.message
          : 'Upload transport failed or timed out') +
        '. Inspect live function metadata before any retry.',
    );
    process.exitCode = 1;
  }
}
