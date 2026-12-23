import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

type BotHealth = { ready: boolean; discord: boolean; redis: boolean; audio: boolean; holdupVictimId?: string };
export function healthHandler(snapshot: () => BotHealth, secret: string) {
  return (req: IncomingMessage, res: ServerResponse) => {
    const supplied = req.headers.authorization;
    if (!secret || secret.length < 32 || !supplied?.startsWith('Bearer ') || !timingSafeEqual(
      Uint8Array.from(createHash('sha256').update(supplied.slice(7)).digest()),
      Uint8Array.from(createHash('sha256').update(secret).digest()),
    )) { res.writeHead(401); res.end(); return; }
    if (req.url !== '/health' || req.method !== 'GET') { res.writeHead(404); res.end(); return; }
    const state = snapshot();
    res.writeHead(state.ready ? 200 : 503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(state));
  };
}
