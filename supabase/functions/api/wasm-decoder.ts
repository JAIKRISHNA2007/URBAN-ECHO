// @ts-types="./decoder-assets/index.d.ts"
import {
  ConfigurationFiles,
  initializeImageMagick,
  MagickImage,
  MagickReadSettings,
  ResourceLimits,
} from './decoder-assets/index.mjs';

let initialized: Promise<void> | undefined;

async function initialize(): Promise<void> {
  const configuration = ConfigurationFiles.default;
  configuration.policy.data = `<policymap>
    <policy domain="delegate" rights="none" pattern="*"/>
    <policy domain="filter" rights="none" pattern="*"/>
    <policy domain="coder" rights="none" pattern="*"/>
    <policy domain="coder" rights="read" pattern="{JPEG,PNG,WEBP}"/>
    <policy domain="path" rights="none" pattern="@*"/>
    <policy domain="resource" name="map" value="0"/>
    <policy domain="resource" name="thread" value="1"/>
  </policymap>`;
  const asset = await Deno.readFile(
    new URL('./image-decoder.wasm.gz', import.meta.url),
  );
  const decompressed = new Blob([asset])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'));
  const wasm = new Uint8Array(await new Response(decompressed).arrayBuffer());
  if (wasm.byteLength !== 15_488_888)
    throw new Error('Unexpected decoder asset size');
  await initializeImageMagick(wasm, configuration);
  ResourceLimits.memory = 48n * 1024n * 1024n;
  ResourceLimits.maxMemoryRequest = 32n * 1024n * 1024n;
  ResourceLimits.maxProfileSize = 1024n * 1024n;
  ResourceLimits.disk = 0n;
  ResourceLimits.width = 4096n;
  ResourceLimits.height = 4096n;
  ResourceLimits.listLength = 2n; // The decoder needs a temporary pixel cache.
}

export async function verifyDecodedImage(
  bytes: Uint8Array,
  format: 'JPEG' | 'PNG' | 'WEBP',
  width: number,
  height: number,
): Promise<boolean> {
  await (initialized ??= initialize());
  const image = MagickImage.create();
  let warned = false;
  image.onWarning = () => {
    warned = true;
    return 0;
  };
  try {
    image.read(bytes, new MagickReadSettings({ format }));
    return !warned && image.width === width && image.height === height;
  } catch {
    return false;
  } finally {
    image.dispose();
  }
}
