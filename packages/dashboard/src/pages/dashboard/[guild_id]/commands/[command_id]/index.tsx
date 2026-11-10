import { GetServerSideProps, GetServerSidePropsContext } from 'next';
import { ReactElement } from 'react';
import DashboardLayout from '../../../../../components/DashboardLayout';
import { getServerSession } from '../../../../../shared/get-server-session';
import { NextPageWithLayout } from '../../../../_app';
import { trpc } from '../../../../../utils/trpc';
import { useRouter } from 'next/router';
import CommandPermissionsEditor from '../../../../../components/CommandPermissionsEditor/CommandPermissionsEditor';

const CommandPage: NextPageWithLayout = () => {
  const router = useRouter();
  const guildId = router.query.guild_id;
  const commandId = router.query.command_id;

  if (
    !guildId ||
    typeof guildId !== 'string' ||
    !commandId ||
    typeof commandId !== 'string'
  ) {
    router.push('/');
    return <></>;
  }

  const { data: ownership, isLoading: ownerLoading, error: ownerError } =
    trpc.guild.getGuildAndUser.useQuery({ id: guildId }, { refetchOnWindowFocus: false });
  const { data, isLoading, error } =
    trpc.command.getCommandAndGuildChannels.useQuery(
      {
        commandId,
        guildId
      },
      { refetchOnWindowFocus: false }
    );

  if (isLoading || ownerLoading) {
    return <div>Loading...</div>;
  }

  if (ownerError || !ownership?.guild) {
    return <div role="alert">{ownerError?.message ?? 'Guild unavailable'}</div>;
  }

  if (error || !data) {
    return <div role="alert">{error?.message ?? 'Command unavailable'}</div>;
  }

  return (
    <div className="p-5">
      <h1 className="font-bold text-2xl mb-10">Edit /{data.command.name}</h1>
      <CommandPermissionsEditor guildId={guildId} commandId={commandId}
        roles={data.roles} permissions={data.permissions.permissions} />
    </div>
  );
};

CommandPage.getLayout = function getLayout(page: ReactElement) {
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

export default CommandPage;
