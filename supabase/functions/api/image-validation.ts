export const maxImageBytes = 5 * 1024 * 1024;
const maxSide = 4096;
const maxPixels = 4_000_000;
const maxSegments = 1024;

export type ImageMime = 'image/jpeg' | 'image/png' | 'image/webp';
type Dimensions = readonly [number, number];

function tag(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + 4));
}

function pngDimensions(bytes: Uint8Array, view: DataView): Dimensions | null {
  if (
    bytes.length < 45 ||
    view.getUint32(0) !== 0x89504e47 ||
    view.getUint32(4) !== 0x0d0a1a0a ||
    view.getUint32(8) !== 13 ||
    tag(bytes, 12) !== 'IHDR'
  )
    return null;

  let hasData = false;
  let offset = 8;
  for (
    let chunks = 0;
    chunks < maxSegments && offset + 12 <= bytes.length;
    chunks++
  ) {
    const length = view.getUint32(offset);
    const type = tag(bytes, offset + 4);
    const end = offset + length + 12;
    if (end > bytes.length) return null;
    // Exclude animation and metadata with a separate decompression budget.
    if (['acTL', 'fcTL', 'fdAT', 'iCCP', 'zTXt', 'iTXt'].includes(type))
      return null;
    if (type === 'IHDR' && offset !== 8) return null;
    if (type === 'IDAT' && length > 0) hasData = true;
    if (type === 'IEND') {
      return hasData && length === 0 && end === bytes.length
        ? [view.getUint32(16), view.getUint32(20)]
        : null;
    }
    offset = end;
  }
  return null;
}

function jpegDimensions(bytes: Uint8Array, view: DataView): Dimensions | null {
  if (bytes.length < 16 || view.getUint16(0) !== 0xffd8) return null;
  let dimensions: Dimensions | null = null;
  let offset = 2;
  let scans = 0;
  for (
    let segments = 0;
    segments < maxSegments && offset + 1 < bytes.length;
    segments++
  ) {
    if (bytes[offset++] !== 0xff) return null;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xd9)
      return scans && offset === bytes.length ? dimensions : null;
    if (
      marker < 0xc0 ||
      (marker >= 0xd0 && marker <= 0xd8) ||
      offset + 2 > bytes.length
    )
      return null;
    const length = view.getUint16(offset);
    const end = offset + length;
    if (length < 2 || end > bytes.length || [0xdc, 0xde, 0xdf].includes(marker))
      return null;
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      ![0xc4, 0xc8, 0xcc].includes(marker)
    ) {
      const components = bytes[offset + 7];
      if (
        dimensions ||
        ![0xc0, 0xc1, 0xc2].includes(marker) ||
        length < 11 ||
        bytes[offset + 2] !== 8 ||
        ![1, 3, 4].includes(components) ||
        length !== 8 + 3 * components
      )
        return null;
      dimensions = [view.getUint16(offset + 5), view.getUint16(offset + 3)];
    }
    offset = end;
    if (marker !== 0xda) continue;
    if (!dimensions || length < 8 || ++scans > 32) return null;
    const entropyStart = offset;
    while (offset + 1 < bytes.length) {
      if (bytes[offset++] !== 0xff) continue;
      const next = bytes[offset];
      if (next === 0 || (next >= 0xd0 && next <= 0xd7)) {
        offset++;
        continue;
      }
      offset--;
      break;
    }
    if (offset <= entropyStart) return null;
  }
  return null;
}

function webpDimensions(bytes: Uint8Array, view: DataView): Dimensions | null {
  if (
    bytes.length < 26 ||
    tag(bytes, 0) !== 'RIFF' ||
    view.getUint32(4, true) !== bytes.length - 8 ||
    tag(bytes, 8) !== 'WEBP'
  )
    return null;
  let canvas: Dimensions | null = null;
  let frame: Dimensions | null = null;
  let offset = 12;
  for (
    let chunks = 0;
    chunks < maxSegments && offset + 8 <= bytes.length;
    chunks++
  ) {
    const type = tag(bytes, offset);
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8;
    const end = start + size + (size % 2);
    if (end > bytes.length || (size % 2 && bytes[end - 1] !== 0)) return null;
    if (type === 'ANIM' || type === 'ANMF') return null;
    if (type === 'VP8X') {
      if (offset !== 12 || size !== 10 || bytes[start] & 0x02) return null;
      const read24 = (index: number) =>
        1 + bytes[index] + (bytes[index + 1] << 8) + (bytes[index + 2] << 16);
      canvas = [read24(start + 4), read24(start + 7)];
    } else if (type === 'VP8 ') {
      if (
        frame ||
        size <= 10 ||
        bytes[start] & 1 ||
        bytes[start + 3] !== 0x9d ||
        view.getUint16(start + 4) !== 0x012a
      )
        return null;
      frame = [
        view.getUint16(start + 6, true) & 0x3fff,
        view.getUint16(start + 8, true) & 0x3fff,
      ];
    } else if (type === 'VP8L') {
      if (frame || size <= 5 || bytes[start] !== 0x2f) return null;
      const bits = view.getUint32(start + 1, true);
      if (bits >>> 29) return null;
      frame = [1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff)];
    }
    offset = end;
    if (
      offset === bytes.length &&
      frame &&
      (!canvas || (canvas[0] === frame[0] && canvas[1] === frame[1]))
    )
      return frame;
  }
  return null;
}

export async function isValidImage(
  bytes: Uint8Array<ArrayBuffer>,
  mime: ImageMime,
  onNativeDecode?: () => void,
): Promise<boolean> {
  if (!bytes.length || bytes.length > maxImageBytes) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dimensions =
    mime === 'image/jpeg'
      ? jpegDimensions(bytes, view)
      : mime === 'image/png'
        ? pngDimensions(bytes, view)
        : webpDimensions(bytes, view);
  if (!dimensions) return false;
  const [width, height] = dimensions;
  if (
    !width ||
    !height ||
    width > maxSide ||
    height > maxSide ||
    width * height > maxPixels
  )
    return false;

  onNativeDecode?.();
  // A runtime without a decoder cannot accept or attach images.
  if (typeof createImageBitmap !== 'function')
    throw new Error('Image decoder unavailable');
  try {
    const bitmap = await createImageBitmap(new Blob([bytes], { type: mime }));
    try {
      return (
        (bitmap.width === width && bitmap.height === height) ||
        (mime === 'image/jpeg' &&
          bitmap.width === height &&
          bitmap.height === width)
      );
    } finally {
      bitmap.close();
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'InvalidStateError')
      return false;
    throw error;
  }
}
