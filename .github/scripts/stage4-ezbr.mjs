// Package the pinned Docker ESZip using the Supabase CLI 3.4.0 binary wire format.
import { readFileSync, writeFileSync } from 'node:fs';
import { brotliCompressSync, constants } from 'node:zlib';
import { assertArtifact } from './stage4-edge-artifact.mjs';

const raw = readFileSync(process.argv[2]);
const wasm = readFileSync('supabase/functions/api/image-decoder.wasm.br');
if (raw.length !== 19992824 || wasm.length !== 4744421 || !raw.includes(wasm))
  throw new Error('Docker ESZip or static decoder mismatch');
const body = Buffer.concat([
  Buffer.from('EZBR'),
  brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } }),
]);
assertArtifact(body);
writeFileSync(process.argv[3], body, { mode: 0o600, flag: 'wx' });
console.log('Verified pinned Docker ESZip, decoder and upload digest.');
