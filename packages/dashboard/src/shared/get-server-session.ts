import { GetServerSidePropsContext } from 'next';
import { unstable_getServerSession } from 'next-auth';
import { authOptions as nextAuthOptions } from '../pages/api/auth/[...nextauth]';

export const getServerSession = async (ctx: {
  req: GetServerSidePropsContext['req'];
  res: GetServerSidePropsContext['res'];
}) => {
  const session = await unstable_getServerSession(ctx.req, ctx.res, nextAuthOptions);
  return session?.error ? null : session;
};
