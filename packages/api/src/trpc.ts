import { initTRPC, TRPCError } from '@trpc/server';
import type { Context } from './createContext';
import superjson from 'superjson';

export const t = initTRPC.context<Context>().create({
  transformer: superjson,
  errorFormatter({ shape, error }) {
    const generic: Record<string, string> = {
      UNAUTHORIZED: 'Your session is missing or has expired. Sign in with Discord again.',
      FORBIDDEN: 'Your Discord roles do not grant access to this action. Ask a server administrator to review access.',
      NOT_FOUND: 'This record no longer exists or is not available here. Refresh the list.',
      CONFLICT: 'This request conflicts with an existing operation. Refresh to check its status before submitting again.',
      INTERNAL_SERVER_ERROR: 'Botlog could not confirm this request. Refresh and check the current state and any affected history before submitting again.',
    };
    const unexpected = error.code === 'INTERNAL_SERVER_ERROR' && error.cause instanceof Error;
    const message = unexpected || error.message === error.code
      ? generic[error.code] ?? 'Botlog could not process this request. Check your input and try again.'
      : error.message;
    return { ...shape, message, data: { ...shape.data, stack: undefined } };
  }
});

export const botProcedure = t.procedure.use(({ ctx, next }) => {
  if (!ctx.botAuthenticated) throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Botlog could not authenticate with its application service. An administrator needs to check the service configuration.' });
  return next();
});
