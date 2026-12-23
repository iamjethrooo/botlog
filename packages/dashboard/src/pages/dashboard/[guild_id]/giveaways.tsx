import { type ReactElement } from 'react';
import { useRouter } from 'next/router';
import DashboardLayout from '../../../components/DashboardLayout';
import { requirePageSession } from '../../../shared/get-server-session';
import GiveawayManager from '../../../components/GiveawayManager/GiveawayManager';
import type { NextPageWithLayout } from '../../_app';

const GiveawaysPage: NextPageWithLayout = () => {
  const router = useRouter();
  const guildId = typeof router.query.guild_id === 'string' ? router.query.guild_id : '';
  return <section><h1 className="page-title">Giveaways</h1><p className="muted mt-2">Create giveaways, review entries, end them, and reroll completed draws.</p>
    {guildId ? <GiveawayManager key={guildId} guildId={guildId} /> : null}</section>;
};
GiveawaysPage.getLayout = (page: ReactElement) => <DashboardLayout>{page}</DashboardLayout>;
export const getServerSideProps = requirePageSession;
export default GiveawaysPage;
