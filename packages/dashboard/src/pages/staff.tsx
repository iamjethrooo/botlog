import { dashboardError } from '@bbc-bot/node/userErrors.cjs';
import Head from 'next/head';
import { useState } from 'react';
import AccountMenu from '../components/AccountMenu/AccountMenu';
import ScheduleManager from '../components/ScheduleManager/ScheduleManager';
import GiveawayManager from '../components/GiveawayManager/GiveawayManager';
import ShopManager from '../components/ShopManager/ShopManager';
import CommunityActivities from '../components/CommunityActivities/CommunityActivities';
import { requirePageSession } from '../shared/get-server-session';
import { trpc } from '../utils/trpc';
import { useConfirmNavigation } from '../components/UnsavedChanges/UnsavedChanges';

export default function StaffPage() {
  const access = trpc.staff.available.useQuery(undefined, { retry: false });
  const confirmNavigation = useConfirmNavigation();
  const [selected, setSelected] = useState('');
  const tool = selected && access.data?.capabilities.includes(selected) ? selected : access.data?.capabilities[0];
  const guildId = access.data?.guildId;
  return <main className="site-width py-6"><Head><title>Staff tools | Botlog</title></Head>
    <header className="flex flex-wrap items-center justify-between gap-3"><h1 className="page-title">Staff tools</h1><AccountMenu /></header>
    {access.error ? <p role="alert" className="status-panel mt-4">{dashboardError(access.error, "staff", false)}</p> : access.isLoading ? <p role="status">Checking access…</p> : !tool ? <p className="status-panel mt-4">No staff tools are assigned to your current Discord roles. Ask a server administrator to configure access.</p> : <>
      <nav aria-label="Staff tools" className="mt-4 flex flex-wrap gap-2">{access.data?.capabilities.map(capability => <button className="button" type="button" key={capability} aria-pressed={tool === capability} onClick={() => { if (capability !== tool && confirmNavigation()) setSelected(capability); }}>{capability}</button>)}</nav>
      {guildId && tool === 'ANNOUNCEMENTS' ? <ScheduleManager key={guildId} guildId={guildId} /> : null}
      {guildId && tool === 'GIVEAWAYS' ? <GiveawayManager key={guildId} guildId={guildId} /> : null}
      {guildId && tool === 'SHOP' ? <ShopManager key={guildId} guildId={guildId} roleRewards={false} /> : null}
      {guildId && tool === 'EVENTS' ? <CommunityActivities key={guildId} guildId={guildId} eventsOnly /> : null}
    </>}
  </main>;
}
export const getServerSideProps = requirePageSession;
