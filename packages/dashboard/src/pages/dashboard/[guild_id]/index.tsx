import { GetServerSideProps, GetServerSidePropsContext } from 'next';
import { useRouter } from 'next/router';
import { ReactElement } from 'react';
import DashboardLayout from '../../../components/DashboardLayout';
import { getServerSession } from '../../../shared/get-server-session';
import { trpc } from '../../../utils/trpc';
import { NextPageWithLayout } from '../../_app';
import Link from 'next/link';

const GuildIndexPage: NextPageWithLayout = () => {
  const router = useRouter();
  const query = router.query.guild_id;
  if (!query || typeof query !== 'string') {
    router.push('/');
  }

  const { data, isLoading, error } = trpc.guild.getGuildAndUser.useQuery(
    { id: query as string },
    { refetchOnWindowFocus: false }
  );

  if (isLoading) {
    return <div>Loading...</div>;
  }

  if (error || !data?.guild) {
    return <div role="alert">{error?.message ?? 'Guild unavailable'}</div>;
  }

  return (
    <div className="p-10">
      <h1 className="text-white text-3xl mb-5">{data.guild.name}</h1>
      <p>Manage this server&apos;s registered commands and temporary voice channels.</p>
      <div className="flex gap-6 mt-6 text-blue-400">
        <Link href={`/dashboard/${query}/commands`}><a>Commands</a></Link>
        <Link href={`/dashboard/${query}/temporary_channels`}><a>Temporary channels</a></Link>
      </div>
    </div>
  );
};

GuildIndexPage.getLayout = function getLayout(page: ReactElement) {
  return <DashboardLayout>{page}</DashboardLayout>;
};

export const getServerSideProps: GetServerSideProps = async (
  ctx: GetServerSidePropsContext
) => {
  const session = await getServerSession(ctx);

  if (!session || !session.user || !session.user.id) {
    return {
      redirect: { destination: '../../api/auth/signin', permanent: false },
      props: {}
    };
  }

  return {
    props: {
      session
    }
  };
};

export default GuildIndexPage;
