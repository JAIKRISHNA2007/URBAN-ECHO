import { createHash } from 'node:crypto';
export const digest =
  'a1c2f0ce57d7633daaea7f86653c3d12506687d2083240139749b2aa9dd4661d';
export const consolidatedDigest =
  '11e028724d5eca53ca258f848c08537378e5cb4349688c2f64db23b1cb45cd03';
export function assertArtifact(body, consolidated = false) {
  if (
    body.length !== (consolidated ? 6256886 : 6248187) ||
    body.toString('ascii', 0, 4) !== 'EZBR' ||
    createHash('sha256').update(body).digest('hex') !==
      (consolidated ? consolidatedDigest : digest)
  )
    throw new Error('Reviewed Stage 4 upload artifact mismatch');
}
