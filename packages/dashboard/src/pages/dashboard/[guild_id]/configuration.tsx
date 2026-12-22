import { useRouter } from 'next/router';
import type { ReactElement } from 'react';
import DashboardLayout from '../../../components/DashboardLayout';
import ServerConfiguration from '../../../components/ServerConfiguration/ServerConfiguration';
import { requirePageSession } from '../../../shared/get-server-session';
import type { NextPageWithLayout } from '../../_app';

const ConfigurationPage: NextPageWithLayout = () => {
  const { query } = useRouter();
  const guildId = typeof query.guild_id === 'string' ? query.guild_id : '';
  return <section><h1 className="page-title">Channel rules and staff access</h1>{guildId ? <ServerConfiguration key={guildId} guildId={guildId} /> : null}</section>;
};
ConfigurationPage.getLayout = (page: ReactElement) => <DashboardLayout>{page}</DashboardLayout>;
export const getServerSideProps = requirePageSession;
export default ConfigurationPage;
