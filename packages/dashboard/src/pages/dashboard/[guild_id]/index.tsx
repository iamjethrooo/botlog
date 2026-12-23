import { dashboardError } from '@bbc-bot/node/userErrors.cjs';
import { useRouter } from 'next/router';
import type { ReactElement } from 'react';
import Link from 'next/link';
import DashboardLayout from '../../../components/DashboardLayout';
import ServerActivity from '../../../components/ServerActivity/ServerActivity';
import OverviewAttention from '../../../components/OverviewAttention/OverviewAttention';
import { requirePageSession } from '../../../shared/get-server-session';
import { trpc } from '../../../utils/trpc';
import type { NextPageWithLayout } from '../../_app';
import type { FeatureHealth } from '@bbc-bot/api/src/guildFeatureHealth';

const badgeStyles = {
  ready: 'border-emerald-300/20 bg-emerald-300/10 text-emerald-200',
  attention: 'border-amber-300/20 bg-amber-300/10 text-amber-200',
  neutral: 'border-white/10 bg-white/5 text-slate-200'
};
const channelStatuses = {
  healthy: { status: 'Healthy', tone: 'ready' }, attention: { status: 'Needs attention', tone: 'attention' },
  disabled: { status: 'Disabled', tone: 'neutral' }, unavailable: { status: 'Check unavailable', tone: 'attention' }
} as const;
function channelStatus(health: FeatureHealth | undefined, checkFailed: boolean) {
  if (checkFailed) return { status: 'Check unavailable', tone: 'attention' as const, detail: 'Botlog could not verify the Discord setup. Its status is unknown. Use Recheck features to try again.' };
  if (!health) return { status: 'Checking…', tone: 'neutral' as const, detail: 'Checking saved settings and Discord.' };
  return { ...channelStatuses[health.state], detail: health.detail };
}

const GuildIndexPage: NextPageWithLayout = () => {
  const { query } = useRouter();
  const guildId = typeof query.guild_id === 'string' ? query.guild_id : '';
  const utils = trpc.useContext();
  const { data, isLoading, isFetching, error, refetch } = trpc.guild.getGuildAndUser.useQuery({ id: guildId }, { enabled: Boolean(guildId) });
  const settings = data?.guild;
  const staff = trpc.staff.available.useQuery(undefined, { enabled: Boolean(settings), retry: false, staleTime: 60000 });
  const commands = trpc.command.getCommands.useQuery({ guildId }, { enabled: Boolean(settings) });
  const channelHealth = trpc.guild.getChannelFeatureHealth.useQuery({ guildId }, { enabled: Boolean(settings), retry: false, refetchOnWindowFocus: false });

  if (isLoading) return <p className="status-panel" role="status">Loading server…</p>;
  if (error) return <div className="status-panel" role="alert">{dashboardError(error, "[guild id]", false)}</div>;
  if (!settings) return <section><h1 className="page-title">Overview</h1><div className="surface mt-5 p-5">
    <h2 className="font-semibold">Waiting for server setup</h2>
    <p className="muted mt-2">BBC Bot has joined, but its server settings haven’t been registered yet.</p>
    <button className="button mt-4" disabled={isFetching} onClick={() => { void refetch(); void utils.guild.getAll.invalidate(); }} type="button">{isFetching ? 'Checking…' : 'Check again'}</button>
  </div></section>;

  const registered = commands.error ? undefined : commands.data?.commands;
  const disabledIds = new Set(settings.disabledCommands);
  const disabledCount = registered?.filter(command => command.toggleSupported && disabledIds.has(command.id)).length ?? 0;
  const missingGiveawayCommands = ['giveaway', 'reroll'].filter(name => !registered?.some(command => command.type === 1 && command.name === name));
  const features = [
    { title: 'Commands', path: '/commands', status: commands.error ? 'Check unavailable' : !registered ? 'Checking…' : registered.length ? 'Registered' : 'Needs attention',
      tone: commands.error || registered?.length === 0 ? 'attention' as const : registered?.length ? 'ready' as const : 'neutral' as const,
      detail: registered ? `${registered.length} registered · ${disabledCount} disabled` : commands.error ? 'Couldn’t check command registration.' : 'Checking command registration.' },
    { title: 'Temporary Voice', path: '/temporary_channels', ...channelStatus(channelHealth.data?.voice, Boolean(channelHealth.error)) },
    { title: 'Welcome Messages', path: '/welcome_messages', ...channelStatus(channelHealth.data?.welcome, Boolean(channelHealth.error)) },
    { title: 'Giveaways', path: '/giveaways', status: commands.error ? 'Check unavailable' : !registered ? 'Checking…' : missingGiveawayCommands.length ? 'Needs attention' : 'Commands ready',
      tone: commands.error || (registered && missingGiveawayCommands.length) ? 'attention' as const : registered ? 'ready' as const : 'neutral' as const,
      detail: !registered ? 'Command registration could not yet be verified.' : missingGiveawayCommands.length ? `Missing: ${missingGiveawayCommands.map(name => `/${name}`).join(', ')}` : 'Giveaway commands are registered.' }
  ];
  const problems = features.filter(feature => feature.tone === 'attention');
  const checking = isFetching || commands.isFetching || channelHealth.isFetching;
  const sharedServer = staff.data?.guildId === guildId;

  return <section>
    <h1 className="page-title">Overview</h1>
    <p className="muted mt-2">Check what needs attention, then get back to managing your community.</p>
    {sharedServer ? <OverviewAttention guildId={guildId} /> : staff.error ? <p className="status-panel mt-5" role="alert">Shared delivery status could not be checked. Try refreshing.</p> :
      !staff.data ? <p className="status-panel mt-5" role="status">Checking available management tools…</p> : null}
    {problems.length ? <section className="mt-4 rounded-xl border border-amber-300/30 bg-amber-300/5 p-4" aria-labelledby="feature-issues">
      <h2 id="feature-issues" className="font-semibold text-amber-200">Feature checks need attention</h2>
      <ul className="mt-2 space-y-2">{problems.map(feature => <li key={feature.path} className="text-sm">
        <Link legacyBehavior href={`/dashboard/${guildId}${feature.path}`}><a className="text-indigo-200 underline">{feature.title}</a></Link>: {feature.detail}
      </li>)}</ul>
    </section> : null}
    <section className="surface mt-5 p-5" aria-labelledby="quick-actions">
      <h2 id="quick-actions" className="text-lg font-semibold">Quick actions</h2>
      <div className="mt-3 flex flex-wrap gap-3">
        {sharedServer ? <>
          <Link legacyBehavior href={`/dashboard/${guildId}/announcements#schedule-editor`}><a className="button">Create announcement</a></Link>
          <Link legacyBehavior href={`/dashboard/${guildId}/giveaways#giveaway-create`}><a className="button">Manage giveaways</a></Link>
          <Link legacyBehavior href={`/dashboard/${guildId}/shop`}><a className="button">Manage shop</a></Link>
        </> : <>
          <Link legacyBehavior href={`/dashboard/${guildId}/commands`}><a className="button">Manage commands</a></Link>
          <Link legacyBehavior href={`/dashboard/${guildId}/welcome_messages`}><a className="button">Edit welcome message</a></Link>
          <Link legacyBehavior href={`/dashboard/${guildId}/temporary_channels`}><a className="button">Manage voice rooms</a></Link>
        </>}
      </div>
    </section>
    <ServerActivity key={guildId} guildId={guildId} compact />
    <section className="surface mt-5 p-5" aria-labelledby="features-heading">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="features-heading" className="text-lg font-semibold">Feature status</h2>
        <button className="button" type="button" disabled={checking} onClick={() => { void Promise.all([refetch(), commands.refetch(), channelHealth.refetch()]); }}>{checking ? 'Checking…' : 'Recheck features'}</button>
      </div>
      <ul className="mt-3 divide-y divide-white/10">{features.map(feature => <li key={feature.path}>
        <Link legacyBehavior href={`/dashboard/${guildId}${feature.path}`}><a className="flex flex-wrap items-center justify-between gap-3 rounded-lg py-3 hover:bg-white/5">
          <div className="min-w-0"><h3 className="text-sm font-semibold">{feature.title}</h3><p className="muted mt-1 break-words">{feature.detail}</p></div>
          <span className={`shrink-0 rounded-full border px-2.5 py-1 text-xs font-semibold ${badgeStyles[feature.tone]}`}>{feature.status}</span>
        </a></Link>
      </li>)}</ul>
    </section>
  </section>;
};
GuildIndexPage.getLayout = (page: ReactElement) => <DashboardLayout>{page}</DashboardLayout>;
export const getServerSideProps = requirePageSession;
export default GuildIndexPage;
