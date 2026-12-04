// Single-function binary update, matching CLI v3.4.0 upsertBundledFunction.
// There is deliberately no source-bundle endpoint, create path, redirect or retry.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertArtifact, digest } from './stage4-edge-artifact.mjs';

const ref = 'ryhkgewtloifyohswxhk';
export function updateUrl() {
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
  url.searchParams.set('ezbr_sha256', digest);
  return url;
}
class UploadStatusError extends Error {}
export async function send(body, token, transport) {
  const response = await transport(updateUrl(), {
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
      403: 'write permission or project policy denied',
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
  assertArtifact(body);
  if (process.env.PROJECT !== ref || !process.env.SUPABASE_ACCESS_TOKEN)
    throw new Error('Project or credential precondition failed');
  try {
    await send(body, process.env.SUPABASE_ACCESS_TOKEN, fetch);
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
