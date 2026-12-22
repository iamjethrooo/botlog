import type { Prisma } from '@prisma/client';
import { gunzipSync } from 'node:zlib';

// Replays keep the original response, including after operator compaction.
// Bound decompression and fail closed on corrupt or unsupported payloads.
export function readEconomyResult(row: { result: Prisma.JsonValue; compressedResult?: ArrayLike<number> | null }) {
  if (!row.compressedResult) return row.result;
  const decoded = JSON.parse(gunzipSync(Uint8Array.from(row.compressedResult), { maxOutputLength: 16 * 1024 * 1024 }).toString('utf8'));
  if (decoded.version !== 1 || decoded.result === null || typeof decoded.result !== 'object' || Array.isArray(decoded.result)) {
    throw new Error('Unsupported compressed economy result.');
  }
  return decoded.result as Prisma.JsonValue;
}
