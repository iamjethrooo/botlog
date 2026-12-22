import { Agent } from 'undici';
import type { ConnectionOptions } from 'node:tls';

export function createDiscordRestAgent() {
  const connect: ConnectionOptions & { family: 4 } = { family: 4 };
  return new Agent({
    // On higher-latency routes, Node's multi-address connection attempts can
    // exhaust the interaction deadline before sending its acknowledgement.
    // Scope IPv4 selection to Discord REST; DNS still selects the address and
    // the default TLS hostname/certificate checks remain enabled.
    connect,
    // Reuse idle Discord connections instead of paying DNS/TCP/TLS setup for
    // each interaction. Server close/keep-alive limits still take precedence.
    keepAliveTimeout: 60_000,
    keepAliveMaxTimeout: 60_000,
  });
}
