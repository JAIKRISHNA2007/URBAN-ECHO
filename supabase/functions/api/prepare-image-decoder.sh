#!/usr/bin/env bash
# Materialize the pinned decoder asset for Edge bundling and local tests.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
curl --fail --silent --show-error --location --max-time 60 \
  https://registry.npmjs.org/@imagemagick/magick-wasm/-/magick-wasm-0.0.46.tgz -o "$scratch/package.tgz"
tar -xOzf "$scratch/package.tgz" package/dist/x86/magick.wasm > "$scratch/image-decoder.wasm"
printf '%s  %s\n' 9d4d47d8cce4317c8dd2c05a57d896d71d99af454ac5d2ab51b43058cee417ae "$scratch/image-decoder.wasm" | sha256sum --check --status
mv -- "$scratch/image-decoder.wasm" image-decoder.wasm
