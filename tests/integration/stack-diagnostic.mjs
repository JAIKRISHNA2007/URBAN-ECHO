// Provider output can include connection strings, tokens, SQL or private paths.
// Emit fixed categories only. Never interpolate text captured from a log.
import { readFileSync } from 'node:fs';

const categories = [
  ['DISK_FULL', /no space left|insufficient disk/i],
  [
    'REGISTRY_THROTTLED',
    /toomanyrequests|too many requests|rate limit exceeded/i,
  ],
  [
    'IMAGE_UNAVAILABLE',
    /manifest unknown|no matching manifest|pull access denied/i,
  ],
  ['PORT_IN_USE', /already allocated|address already in use/i],
  [
    'DOCKER_UNAVAILABLE',
    /DockerLifecycleInspectError|cannot connect to the docker daemon/i,
  ],
  [
    'MISSING_FUNCTION_ASSET',
    /static file.*(?:missing|not found)|no such file.*image-decoder/i,
  ],
  ['SQL_MIGRATION', /SQLSTATE [0-9A-Z]{5}|failed to apply migration/i],
  [
    'TLS_TRUST',
    /certificate signed by unknown authority|certificate verify failed/i,
  ],
  [
    'NETWORK',
    /dial tcp|connection reset by peer|i\/o timeout|temporary failure in name resolution/i,
  ],
  ['UNHEALTHY_SERVICE', /unhealthy|failed health check/i],
];
const content = process.argv
  .slice(2)
  .map((path) => readFileSync(path, 'utf8'))
  .join('\n');
console.error(
  '::error::Supabase local startup diagnostic ' +
    (categories.find(([, pattern]) => pattern.test(content))?.[0] ??
      'UNCLASSIFIED'),
);
