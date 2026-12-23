import { dashboardError } from '@bbc-bot/node/userErrors.cjs';
import { useRouter } from 'next/router';
import { useState, type FormEvent, type ReactElement } from 'react';
import Link from 'next/link';
import DashboardLayout from '../../../components/DashboardLayout';
import ResourcePicker from '../../../components/ResourcePicker/ResourcePicker';
import FormActions from '../../../components/FormActions/FormActions';
import { useUnsavedChanges } from '../../../components/UnsavedChanges/UnsavedChanges';
import { trpc } from '../../../utils/trpc';
import { requirePageSession } from '../../../shared/get-server-session';
import type { NextPageWithLayout } from '../../_app';

const settingLabels = {
  startingCash: 'Starting wallet coins', minCashPerChat: 'Minimum chat reward', maxCashPerChat: 'Maximum chat reward',
  interval: 'Seconds between chat rewards', roleIdInmate: 'Inmate role', starboardChannelId: 'Starboard channel',
};
type Check = { name: string; ready: boolean; detail: string; href?: string };

function SetupChecks({ checks, guildId }: { checks: Check[]; guildId: string }) {
  return <ul className="mt-3 divide-y divide-white/10">{checks.map(check => <li className="py-3" key={check.name}>
    <p className="text-sm font-semibold">{settingLabels[check.name as keyof typeof settingLabels] ?? check.name} · {check.ready ? 'Ready' : 'Needs attention'}</p>
    <p className="muted mt-1">{Object.entries(settingLabels).reduce((text, [key, label]) => text.replaceAll(key, label.toLowerCase()), check.detail)
      .replace('through the bot settings command', 'using the form below')}</p>
    {check.href ? <Link legacyBehavior href={`/dashboard/${guildId}/${check.href}`}><a className="button mt-2">Configure {check.name.toLowerCase()}</a></Link> : null}
  </li>)}</ul>;
}

function SharedSettings({ guildId, initial, onSaved }: { guildId: string; initial: Record<string, string>; onSaved: () => void }) {
  const [draft, setDraft] = useState(initial);
  const [baseline, setBaseline] = useState(initial);
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);
  useUnsavedChanges(dirty);
  const roles = trpc.guild.getRoles.useQuery({ guildId }, { retry: false });
  const channels = trpc.staff.channels.useQuery({ guildId }, { retry: false });
  const save = trpc.setup.save.useMutation({ onSuccess: () => { setBaseline(draft); onSaved(); } });
  function submit(event: FormEvent) {
    event.preventDefault();
    save.mutate({ guildId, startingCash: Number(draft.startingCash), minCashPerChat: Number(draft.minCashPerChat),
      maxCashPerChat: Number(draft.maxCashPerChat), interval: Number(draft.interval),
      roleIdInmate: draft.roleIdInmate ?? '', starboardChannelId: draft.starboardChannelId ?? '' });
  }
  return <form className="surface p-5" onSubmit={submit}>
    <h2 className="text-lg font-semibold">Shared economy settings</h2>
    <p className="muted mt-2">These changes affect shared wallets and rewards across servers. Select roles and channels from this server.</p>
    <fieldset disabled={save.isLoading || !roles.data || !channels.data} className="mt-4 grid gap-4 sm:grid-cols-2">
      {(['startingCash', 'minCashPerChat', 'maxCashPerChat', 'interval'] as const).map(key => <label key={key} className="grid gap-2 text-sm">
        {settingLabels[key]}
        <input className="field" type="number" required min={key === 'interval' ? 1 : 0} max={key === 'interval' ? 86400 : 2147483647}
          step={1} value={draft[key] ?? ''} onChange={event => { save.reset(); setDraft({ ...draft, [key]: event.target.value }); }} />
      </label>)}
      <ResourcePicker label="Inmate role" required value={draft.roleIdInmate ?? ''}
        options={roles.data?.roles.filter(role => role.id !== guildId && !role.managed).map(role => ({ id: role.id, name: `@${role.name}` })) ?? []}
        onChange={value => { save.reset(); setDraft({ ...draft, roleIdInmate: value }); }} />
      <ResourcePicker label="Starboard channel" required value={draft.starboardChannelId ?? ''}
        options={channels.data?.channels.map(channel => ({ id: channel.id, name: `#${channel.name}` })) ?? []}
        onChange={value => { save.reset(); setDraft({ ...draft, starboardChannelId: value }); }} />
      <div className="sm:col-span-2"><FormActions dirty={dirty} saving={save.isLoading} saved={save.isSuccess} label="Save shared settings"
        disabled={Number(draft.maxCashPerChat) < Number(draft.minCashPerChat)} onDiscard={() => { setDraft(baseline); save.reset(); }} /></div>
    </fieldset>
    {Number(draft.maxCashPerChat) < Number(draft.minCashPerChat) ? <p role="alert" className="mt-3 text-sm text-rose-200">Maximum chat reward must be at least the minimum.</p> : null}
    {roles.isLoading || channels.isLoading ? <p role="status" className="muted mt-3">Loading roles and channels…</p> : null}
    {save.error || roles.error || channels.error ? <p role="alert" className="mt-3 text-sm text-rose-200">{(save.error ? dashboardError(save.error, "setup", true) : undefined) || (roles.error ? dashboardError(roles.error, "setup", false) : undefined) || (channels.error ? dashboardError(channels.error, "setup", false) : undefined)}</p> : null}
  </form>;
}

function Checklist({ guildId }: { guildId: string }) {
  const report = trpc.setup.checklist.useQuery({ guildId }, { retry: false, refetchOnWindowFocus: false });
  const utils = trpc.useContext();
  const required = report.data?.checks.filter(check => check.name !== 'Internal API secret' && !check.href) ?? [];
  const missing = required.filter(check => !check.ready);
  const ready = required.filter(check => check.ready);
  return <div className="mt-6 grid gap-6">
    <section className="surface p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Administrator setup</h2>
        <button className="button" type="button" disabled={report.isFetching} onClick={() => void report.refetch()}>{report.isFetching ? 'Checking…' : 'Check again'}</button>
      </div>
      <p className="muted mt-2">Complete required settings here. Optional features and operator tasks are listed separately below.</p>
      {report.isLoading ? <p role="status" className="muted mt-3">Checking saved settings and Discord…</p> : report.error ?
        <p role="alert" className="mt-3 text-rose-200">{dashboardError(report.error, "setup", false)}</p> : <>
          {missing.length ? <SetupChecks checks={missing} guildId={guildId} /> : <p role="status" className="mt-4 text-sm text-emerald-200">Required administrator setup is complete.</p>}
          {ready.length ? <details className="mt-4"><summary className="cursor-pointer text-sm text-slate-300">Ready checks ({ready.length})</summary><SetupChecks checks={ready} guildId={guildId} /></details> : null}
        </>}
    </section>
    {report.data ? <SharedSettings guildId={guildId} initial={report.data.settings} onSaved={() => {
      void report.refetch(); void utils.guild.getRecentActivity.invalidate({ guildId });
    }} /> : null}
    {report.data ? <details className="surface p-5">
      <summary className="cursor-pointer font-semibold">Optional features</summary>
      <p className="muted mt-3">Enable these only when your community needs them.</p>
      <SetupChecks checks={report.data.checks.filter(check => Boolean(check.href))} guildId={guildId} />
    </details> : null}
    <details className="surface p-5">
      <summary className="cursor-pointer font-semibold">Operator-only configuration{report.data?.checks.some(check => check.name === 'Internal API secret' && !check.ready) ? ' · Needs attention' : ''}</summary>
      <p className="muted mt-3">The person hosting the bot must complete these tasks in its private runtime configuration. Administrators cannot change them here.</p>
      {report.data ? <SetupChecks checks={report.data.checks.filter(check => check.name === 'Internal API secret')} guildId={guildId} /> : null}
      <p className="muted mt-3">Ask the operator to verify the general channel, giveaway channel, and external-service credentials. Secret values are never displayed here.</p>
      <p className="muted mt-2">Operator reference: <code>GENERAL_CHANNEL_ID</code>, <code>GIVEAWAY_CHANNEL_ID</code>, and matching <code>BOT_API_SECRET</code> values in both services.</p>
    </details>
  </div>;
}
const SetupPage: NextPageWithLayout = () => {
  const { query } = useRouter();
  const guildId = typeof query.guild_id === 'string' ? query.guild_id : '';
  return <section><h1 className="page-title">Setup checklist</h1>{guildId ? <Checklist key={guildId} guildId={guildId} /> : null}</section>;
};
SetupPage.getLayout = (page: ReactElement) => <DashboardLayout>{page}</DashboardLayout>;
export const getServerSideProps = requirePageSession;
export default SetupPage;
