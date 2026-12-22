/**
 * This file contains tRPC's HTTP response handler
 */
import { createNextApiHandler } from '@trpc/server/adapters/next';
import { appRouter } from '@bbc-bot/api/src/routers/index';
import { createContext } from '@bbc-bot/api/src/createContext';
import { guardApiRequest } from '../../../server/request-guard';

// export API handler
const handler = createNextApiHandler({
  router: appRouter,
  createContext,
  onError({ path, error }) {
    if (path === 'economyReport.weekly') {
      const cause = error.cause as { code?: unknown } | undefined;
      const databaseCode = typeof cause?.code === 'string' && /^P\d{4}$/.test(cause.code) ? cause.code : undefined;
      console.warn('Economy report request failed', { code: error.code, databaseCode });
    }
  },
});

export default function trpc(...[req, res]: Parameters<typeof handler>) {
  if (!guardApiRequest(req, res)) return;
  return handler(req, res);
}
