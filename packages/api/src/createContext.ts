// src/server/router/context.ts
import type * as trpc from '@trpc/server';
import type * as trpcNext from '@trpc/server/adapters/next';
import type { Session } from 'next-auth';
import { unstable_getServerSession as getServerSession } from 'next-auth';
import { authOptions as nextAuthOptions } from '../../dashboard/src/pages/api/auth/[...nextauth]';
import { prisma } from './db/client';
import { isBotRequest } from './botAuth';

type CreateContextOptions = {
  session: Session | null;
  botAuthenticated?: boolean;
};

/** Use this helper for:
 * - testing, so we dont have to mock Next.js' req/res
 * - trpc's `createSSGHelpers` where we don't have req/res
 **/
export const createContextInner = async (opts: CreateContextOptions) => {
  return {
    session: opts.session,
    botAuthenticated: opts.botAuthenticated === true,
    prisma
  };
};

/**
 * This is the actual context you'll use in your router
 * @link https://trpc.io/docs/context
 **/
export const createContext = async (
  opts: trpcNext.CreateNextContextOptions
) => {
  if (isBotRequest(opts.req.headers.authorization, process.env.BOT_API_SECRET)) {
    return createContextInner({ session: null, botAuthenticated: true });
  }
  const session = await getServerSession(opts.req, opts.res, nextAuthOptions);

  return await createContextInner({
    session: session?.error ? null : session
  });
};

export type Context = trpc.inferAsyncReturnType<typeof createContext>;
