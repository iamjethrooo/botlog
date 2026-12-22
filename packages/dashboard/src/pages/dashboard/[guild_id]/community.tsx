import { useRouter } from 'next/router';
import type { ReactElement } from 'react';
import DashboardLayout from '../../../components/DashboardLayout';
import CommunityActivities from '../../../components/CommunityActivities/CommunityActivities';
import { requirePageSession } from '../../../shared/get-server-session';
import type { NextPageWithLayout } from '../../_app';

const CommunityPage: NextPageWithLayout = () => {
  const { query } = useRouter();
  const guildId = typeof query.guild_id === 'string' ? query.guild_id : '';
  return <section><h1 className="page-title">Events and quests</h1>{guildId ? <CommunityActivities key={guildId} guildId={guildId} /> : null}</section>;
};
CommunityPage.getLayout = (page: ReactElement) => <DashboardLayout>{page}</DashboardLayout>;
export const getServerSideProps = requirePageSession;
export default CommunityPage;
