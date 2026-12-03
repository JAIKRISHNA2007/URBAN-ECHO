import { readFileSync } from 'node:fs';

function fail(label) {
  console.error('::error::' + label);
  process.exit(1);
}
let list;
try {
  const raw = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  list = Array.isArray(raw) ? raw : raw?.functions;
} catch {
  fail('Function listing contains invalid JSON');
}
if (!Array.isArray(list)) fail('Unexpected function listing format');
const matches = list.filter((f) => f?.slug === 'api');
if (matches.length !== 1) fail('Expected exactly one api function');
const [api] = matches;
if (
  api.status !== 'ACTIVE' ||
  api.verify_jwt !== true ||
  !Number.isSafeInteger(api.version)
)
  fail('Function status, version or JWT metadata mismatch');
if (process.argv[3] === 'baseline') {
  if (api.version !== 3 || api.updated_at !== 1795848857778)
    fail('Function baseline mismatch');
} else if (process.argv[3] !== 'deployed' || api.version <= 3)
  fail('Deployed version mismatch');
console.log(
  'Verified ACTIVE api version ' + api.version + ' with JWT verification',
);
