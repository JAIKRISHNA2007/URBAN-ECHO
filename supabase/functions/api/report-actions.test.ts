import assert from 'node:assert/strict';

import type { ActionInput } from './handler.ts';
import { createReportActions } from './report-actions.ts';

const mediaId = '70000000-0000-4000-8000-000000000001';
const actorId = '70000000-0000-4000-8000-000000000002';
const villageId = '70000000-0000-4000-8000-000000000003';
const path = `${villageId}/${actorId}/${mediaId}.jpg`;
const request: ActionInput = {
  actor_id: actorId,
  operation_id: '70000000-0000-4000-8000-000000000004',
  action_name: 'report_create',
  input: { media_ids: [mediaId] },
  payload_hash: 'a'.repeat(64),
};

const unusedStorage = {
  download: () => Promise.reject(new Error('unexpected download')),
  signRead: () => Promise.reject(new Error('unexpected read signing')),
  signUpload: () => Promise.reject(new Error('unexpected upload signing')),
};

Deno.test(
  'media preparation denial and receipt replay skip Storage',
  async () => {
    for (const prepared of [
      { error: 'invalid_media' },
      { data: { receipt: { reference: 'R-example' } } },
    ]) {
      const dispatch = createReportActions((input) => {
        assert.equal(input.action_name, 'report_media_prepare');
        return Promise.resolve(prepared);
      }, unusedStorage);
      assert.deepEqual(
        await dispatch(request),
        'error' in prepared ? prepared : { data: prepared.data.receipt },
      );
    }
  },
);

// Synthetic 16×16 gradient encoded with ImageMagick. Contains no user data.
const images = {
  'image/jpeg':
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAAQABADAREAAhEBAxEB/8QAFgABAQEAAAAAAAAAAAAAAAAAAAcI/8QAFxAAAwEAAAAAAAAAAAAAAAAAAAEVUv/EABYBAQEBAAAAAAAAAAAAAAAAAAAIBP/EABcRAAMBAAAAAAAAAAAAAAAAAAAWYhf/2gAMAwEAAhEDEQA/AMsXVszZ1BfD5QurYzqA+UTy6tl551BFj5QurYzqA+Uf/9k=',
  'image/png':
    'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQBAMAAADt3eJSAAAAMFBMVEX/AADuABHdACLMADO7AESqAFWZAGaIAHd3AIhmAJlVAKpEALszAMwiAN0RAO4AAP8lworGAAAAO0lEQVQI1zXBwQAAIQAAwVVIIYUUUkghhRRSSCGFUziFFFKozzYDTxBRJJFFEVU00cUQU3ziF0tscXQBlZU/wUAVODIAAAAASUVORK5CYII=',
  'image/webp':
    'UklGRkoAAABXRUJQVlA4ID4AAAAwAgCdASoQABAAAgA0JbACdGuA/wAFu1l1EAD+9YZ6ZaqopAwE3//bTZX7eTX/3CMKP/+5zPdRWtkLpAAAAA==',
} as const;
type Mime = keyof typeof images;
const imageBytes = (mime: Mime) => Uint8Array.fromBase64(images[mime]);

function attachment(blob: Blob, mime: Mime, size = blob.size) {
  let commits = 0;
  const dispatch = createReportActions(
    (input) => {
      if (input.action_name === 'report_media_prepare') {
        return Promise.resolve({
          data: {
            media: [
              {
                media_id: mediaId,
                storage_path: path,
                mime_type: mime,
                byte_size: size,
              },
            ],
          },
        });
      }
      commits++;
      assert.equal(input.payload_hash, request.payload_hash);
      assert.match(input.verified_media?.[mediaId] ?? '', /^[0-9a-f]{64}$/);
      return Promise.resolve({ data: { reference: 'R-example' } });
    },
    { ...unusedStorage, download: () => Promise.resolve(blob) },
  );
  return { dispatch, commits: () => commits };
}

function offsetOf(bytes: Uint8Array, pattern: number[]): number {
  const offset = bytes.findIndex((_, index) =>
    pattern.every((value, i) => bytes[index + i] === value),
  );
  assert.notEqual(offset, -1);
  return offset;
}

Deno.test(
  'genuine JPEG, PNG, and WebP decode before report commit',
  async () => {
    for (const mime of Object.keys(images) as Mime[]) {
      const sample = attachment(
        new Blob([imageBytes(mime)], { type: mime }),
        mime,
      );
      assert.deepEqual(
        await sample.dispatch(request),
        { data: { reference: 'R-example' } },
        mime,
      );
      assert.equal(sample.commits(), 1);
    }
  },
);

Deno.test(
  'invalid image content never invokes the report commit RPC',
  async () => {
    for (const mime of Object.keys(images) as Mime[]) {
      const bytes = imageBytes(mime);
      const malformed = bytes.slice();
      // Preserve container size, MIME and frame dimensions but corrupt codec data.
      if (mime === 'image/jpeg') {
        const sof = offsetOf(malformed, [255, 192]);
        malformed[sof + 11] = 0; // Invalid sampling factors.
      } else if (mime === 'image/png') {
        const idat = offsetOf(malformed, [73, 68, 65, 84]);
        malformed[idat + 4] = 0; // Invalid zlib header.
      } else {
        const frame = offsetOf(malformed, [86, 80, 56, 32]);
        malformed.fill(255, frame + 18); // Invalid VP8 compressed frame.
      }
      for (const invalid of [bytes.subarray(0, -3), malformed]) {
        const sample = attachment(new Blob([invalid], { type: mime }), mime);
        assert.deepEqual(
          await sample.dispatch(request),
          { error: 'invalid_media' },
          mime,
        );
        assert.equal(sample.commits(), 0);
      }
    }
    for (const sample of [
      attachment(
        new Blob([imageBytes('image/png')], { type: 'image/jpeg' }),
        'image/jpeg',
      ),
      attachment(
        new Blob([imageBytes('image/png')], { type: 'image/png' }),
        'image/jpeg',
      ),
      attachment(
        new Blob([new Uint8Array(5 * 1024 * 1024 + 1)], { type: 'image/png' }),
        'image/png',
        5 * 1024 * 1024,
      ),
    ]) {
      assert.deepEqual(await sample.dispatch(request), {
        error: 'invalid_media',
      });
      assert.equal(sample.commits(), 0);
    }
  },
);

Deno.test(
  'excessive declared dimensions and pixel count fail before decode',
  async () => {
    for (const [width, height] of [
      [4097, 1],
      [2500, 2500],
    ]) {
      const png = imageBytes('image/png');
      const dimensions = new DataView(png.buffer);
      dimensions.setUint32(16, width);
      dimensions.setUint32(20, height);
      const sample = attachment(
        new Blob([png], { type: 'image/png' }),
        'image/png',
      );
      assert.deepEqual(await sample.dispatch(request), {
        error: 'invalid_media',
      });
      assert.equal(sample.commits(), 0);
    }
  },
);

Deno.test(
  'upload signing stays outside SQL and requires sufficient reservation lifetime',
  async () => {
    for (const hours of [1, 24]) {
      const upload = { ...request, action_name: 'upload_reserve' as const };
      const dispatch = createReportActions(
        (input) => {
          assert.deepEqual(input, upload);
          return Promise.resolve({
            data: {
              media_id: mediaId,
              storage_path: path,
              expires_at: new Date(
                Date.now() + hours * 3_600_000,
              ).toISOString(),
            },
          });
        },
        hours === 1
          ? unusedStorage
          : {
              ...unusedStorage,
              signUpload: (objectPath) => {
                assert.equal(objectPath, path);
                return Promise.resolve('fictional-upload-result');
              },
            },
      );
      const result = await dispatch(upload);
      if (hours === 1) assert.deepEqual(result, { error: 'request_conflict' });
      else assert.match(JSON.stringify(result), /fictional-upload-result/);
    }
  },
);

Deno.test(
  'read signing runs only when the RPC authorizes an attached object',
  async () => {
    const read = { ...request, action_name: 'media_read' as const };
    const denied = createReportActions(
      () => Promise.resolve({ error: 'not_found' }),
      unusedStorage,
    );
    assert.deepEqual(await denied(read), { error: 'not_found' });
    const allowed = createReportActions(
      () => Promise.resolve({ data: { storage_path: path } }),
      {
        ...unusedStorage,
        signRead: (objectPath, ttl) => {
          assert.equal(objectPath, path);
          assert.equal(ttl, 300);
          return Promise.resolve('https://example.invalid/local-test');
        },
      },
    );
    assert.match(JSON.stringify(await allowed(read)), /example\.invalid/);
  },
);

Deno.test(
  'an overlapping decode fails temporarily without buffering a second image',
  async () => {
    const mime = 'image/jpeg';
    const blob = new Blob([imageBytes(mime)], { type: mime });
    let downloads = 0;
    let commits = 0;
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<Blob>();
    const dispatch = createReportActions(
      (input) => {
        if (input.action_name === 'report_media_prepare') {
          return Promise.resolve({
            data: {
              media: [
                {
                  media_id: mediaId,
                  storage_path: path,
                  mime_type: mime,
                  byte_size: blob.size,
                },
              ],
            },
          });
        }
        commits++;
        return Promise.resolve({ data: { reference: 'R-example' } });
      },
      {
        ...unusedStorage,
        download: () => {
          downloads++;
          started.resolve();
          return release.promise;
        },
      },
    );
    const first = dispatch(request);
    await started.promise;
    try {
      assert.deepEqual(await dispatch(request), { error: 'unavailable' });
      assert.equal(downloads, 1);
      assert.equal(commits, 0);
    } finally {
      release.resolve(blob);
      await first;
    }
    assert.equal(commits, 1);
  },
);

Deno.test(
  'report tracing distinguishes download, preflight, decode and attachment',
  async () => {
    const mime = 'image/jpeg';
    const jpg = imageBytes(mime);
    const badDecode = jpg.slice();
    badDecode[offsetOf(badDecode, [255, 192]) + 11] = 0;
    for (const [bytes, type, expected, commits] of [
      [jpg, 'image/png', 'storage-download', 0],
      [jpg.subarray(0, -3), mime, 'image-preflight', 0],
      [badDecode, mime, 'wasm-decoder', 0],
      [jpg, mime, 'attachment-rpc', 1],
    ] as const) {
      const sample = attachment(new Blob([bytes], { type }), mime);
      const stages: string[] = [];
      await sample.dispatch(request, (stage) => stages.push(stage));
      assert.equal(stages.at(-1), expected);
      assert.equal(sample.commits(), commits);
    }
  },
);

Deno.test(
  'resolution evidence uses the staff-only preparation before decoding and hashing',
  async () => {
    const bytes = imageBytes('image/png');
    const calls: string[] = [];
    const dispatch = createReportActions(
      async (input) => {
        calls.push(input.action_name);
        if (input.action_name === 'resolution_media_prepare')
          return {
            data: {
              media: [
                {
                  media_id: mediaId,
                  storage_path: path,
                  mime_type: 'image/png',
                  byte_size: bytes.length,
                },
              ],
            },
          };
        assert.match(input.verified_media?.[mediaId] ?? '', /^[a-f0-9]{64}$/);
        return { data: { status: 'resolved' } };
      },
      {
        ...unusedStorage,
        download: () =>
          Promise.resolve(new Blob([bytes], { type: 'image/png' })),
      },
    );
    assert.deepEqual(
      await dispatch({ ...request, action_name: 'admin_resolve' }),
      { data: { status: 'resolved' } },
    );
    assert.deepEqual(calls, ['resolution_media_prepare', 'admin_resolve']);
  },
);

Deno.test(
  'corrupt resolution evidence never reaches the committing RPC',
  async () => {
    const bytes = imageBytes('image/png').slice(0, 16);
    const calls: string[] = [];
    const dispatch = createReportActions(
      async (input) => {
        calls.push(input.action_name);
        return {
          data: {
            media: [
              {
                media_id: mediaId,
                storage_path: path.replace('.jpg', '.png'),
                mime_type: 'image/png',
                byte_size: bytes.length,
              },
            ],
          },
        };
      },
      {
        ...unusedStorage,
        download: async () => new Blob([bytes], { type: 'image/png' }),
      },
    );
    assert.deepEqual(
      await dispatch({ ...request, action_name: 'admin_resolve' }),
      { error: 'invalid_media' },
    );
    assert.deepEqual(calls, ['resolution_media_prepare']);
  },
);
