import { createHash, timingSafeEqual } from 'node:crypto';

export function isBotRequest(authorization: string | undefined, secret: string | undefined) {
  if (!secret || secret.length < 32 || !authorization?.startsWith('Bearer ')) return false;

  const supplied = createHash('sha256').update(authorization.slice(7)).digest();
  const expected = createHash('sha256').update(secret).digest();
  return timingSafeEqual(Uint8Array.from(supplied), Uint8Array.from(expected));
}
