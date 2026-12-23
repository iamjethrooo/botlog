import { trpcNode } from '../trpc';

type Rules = Awaited<ReturnType<typeof trpcNode.rules.forBot.query>>;
const cached = new Map<string, { expiresAt: number; rules: Rules }>();
const pending = new Map<string, Promise<Rules>>();

export async function getServerRules(guildId: string): Promise<Rules> {
  const saved = cached.get(guildId);
  if (saved && saved.expiresAt > Date.now()) return saved.rules;
  let request = pending.get(guildId);
  if (!request) {
    request = trpcNode.rules.forBot.query({ guildId }).then(rules => {
      cached.set(guildId, { rules, expiresAt: Date.now() + 30000 });
      return rules;
    }).finally(() => pending.delete(guildId));
    pending.set(guildId, request);
  }
  return request;
}
