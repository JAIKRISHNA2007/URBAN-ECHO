#!/usr/bin/env bash
# Materialize the pinned decoder asset for Edge bundling and local tests.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
curl --fail --silent --show-error --location --max-time 60 \
  https://registry.npmjs.org/@imagemagick/magick-wasm/-/magick-wasm-0.0.46.tgz -o "$scratch/package.tgz"
# Extract only the SDK glue, declarations, required WASM and notices.
# Keeping the npm package itself out of the Edge graph avoids shipping both WASM builds.
extract() {
  tar -xOzf "$scratch/package.tgz" "package/$1" > "$scratch/$2"
  printf '%s  %s\n' "$3" "$scratch/$2" | sha256sum --check --status
}
extract dist/x86/magick.wasm image-decoder.wasm 9d4d47d8cce4317c8dd2c05a57d896d71d99af454ac5d2ab51b43058cee417ae
extract dist/index.js index.mjs 7106d329c5b70dc7028f259804a4cf451e51752d20bc4d0daaa83d6712452931
extract dist/index.d.ts index.d.ts d75e9aff420fab10a92775497425c7638226a22ccfdecb82525cb81f4ba3910b
extract LICENSE LICENSE cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30
extract NOTICE NOTICE 253997f509bd6a2397b4cb33a4e6ecd671feec8c09117b03fd698e6e824e2e68
# The upstream declarations include browser canvas APIs. Only the type file
# needs the DOM definitions, and no browser code is used by the decoder.
sed -i '1i/// <reference lib="dom" />' "$scratch/index.d.ts"
mkdir -p decoder-assets
mv -- "$scratch"/{index.mjs,index.d.ts,LICENSE,NOTICE} decoder-assets/
node --input-type=module - "$scratch/image-decoder.wasm" "$scratch/image-decoder.wasm.br" <<'JS'
import { readFileSync, writeFileSync } from 'node:fs';
import { brotliCompressSync, constants } from 'node:zlib';
writeFileSync(process.argv[3], brotliCompressSync(readFileSync(process.argv[2]), {
  params: { [constants.BROTLI_PARAM_QUALITY]: 9 },
}));
JS
mv -- "$scratch/image-decoder.wasm.br" image-decoder.wasm.br
