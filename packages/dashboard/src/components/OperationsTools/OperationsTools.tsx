import { dashboardError } from '@bbc-bot/node/userErrors.cjs';
import { useState } from 'react';
import { trpc } from '../../utils/trpc';
import ReviewDialog from '../ReviewDialog/ReviewDialog';

const backgroundWorkers = [
  {
    name: 'schedules',
    label: 'Announcements and reminders',
    description: 'Sends announcements and reminder messages when they are due.',
  },
  {
    name: 'giveaways',
    label: 'Giveaway publishing and rerolls',
    description: 'Publishes requested giveaways and processes winner rerolls.',
  },
  {
    name: 'recovery',
    label: 'Role delivery and recovery',
    description: 'Completes pending role changes for purchases, jail, and bail.',
  },
  {
    name: 'rooms',
    label: 'Voice room ownership',
    description: 'Updates temporary voice room permissions when the owner changes.',
  },
  {
    name: 'color_roles',
    label: 'Temporary color roles',
    description: 'Applies temporary color roles and removes them when they expire.',
  },
];

export function WorkerStatus({ guildId }: { guildId: string }) {
  const report = trpc.operations.queueHealth.useQuery({ guildId }, { retry: false, refetchInterval: 30000 });
  return <section className="surface mt-6 p-5">
    <h2 className="text-lg font-semibold">Background work</h2>
    {report.error ? <p role="alert">{dashboardError(report.error, "Operations Tools", false)}</p> : !report.data ? <p role="status">Loading worker status…</p> : <>
      <p className="muted mt-2">{report.data.pending} queued deliveries · {report.data.uncertain} uncertain · {report.data.roles} role actions · {report.data.giveaways} giveaway actions</p>
      <p className="muted mt-2">Oldest queued occurrence: {report.data.oldestAt?.toLocaleString() ?? 'None'}</p>
      <ul className="mt-4 divide-y divide-white/10">{backgroundWorkers.map(({ name, label, description }) => {
        const worker = report.data.workers.find(row => row.name === name);
        const stale = !worker?.succeededAt || report.data.asOf.getTime() - worker.succeededAt.getTime() > 120000;
        const failed = worker?.failedAt && (!worker.succeededAt || worker.failedAt > worker.succeededAt);
        return <li className="py-2" key={name}>
          <div><strong>{label}</strong> · {failed ? 'Last run failed' : stale ? 'No recent successful run' : worker?.running ? 'Running' : 'Current'}
            <span className="muted"> · Last success: {worker?.succeededAt?.toLocaleString() ?? 'Not reported'}</span></div>
          <p className="muted mt-1 text-sm">{description}</p>
        </li>;
      })}</ul>
      <p className="muted mt-4">{report.data.archivalCandidates} completed delivery records are older than one year. This report does not delete records.</p>
    </>}
  </section>;
}

type AttentionSource = 'schedules' | 'giveaways' | 'roles' | 'colors';

export function AttentionInbox({ guildId, initialSource = 'schedules' }: { guildId: string; initialSource?: AttentionSource }) {
  const [source, setSource] = useState<AttentionSource>(initialSource);
  const [dialog, setDialog] = useState<{ id: string; title: string; status: string; detail: string | null; source: AttentionSource; action: 'review' | 'close' }>();
  const [cursors, setCursors] = useState<string[]>([]);
  const [notice, setNotice] = useState('');
  const report = trpc.attention.list.useQuery({ guildId, source, cursor: cursors.at(-1) }, { retry: false, refetchInterval: 30000 });
  const utils = trpc.useContext();
  const retry = trpc.recovery.retry.useMutation({ onSuccess: () => { setNotice('Safe role retry queued.'); void utils.attention.list.invalidate(); } });
  const review = trpc.attention.review.useMutation({ onSuccess: result => { setDialog(undefined); setNotice(result.note); void utils.guild.getRecentActivity.invalidate(); } });
  const close = trpc.attention.close.useMutation({ onSuccess: () => {
    setNotice('Record resolved. No messages were resent and no coins were moved.');
    setDialog(undefined);
    void utils.attention.list.invalidate(); void utils.operations.queueHealth.invalidate(); void utils.guild.getRecentActivity.invalidate();
  } });
  const pending = review.isLoading || close.isLoading;
  return <section id="attention-inbox" className="surface mt-6 scroll-mt-5 p-5">
    <h2 className="text-lg font-semibold">Needs attention</h2>
    <p className="muted mt-2">Review saved outcomes before repeating an action. Only idempotent role operations offer a retry.</p>
    <label className="mt-4 grid gap-2">Source<select className="field" value={source} onChange={event => {
      setSource(event.target.value as typeof source); setCursors([]); setNotice('');
    }}><option value="schedules">Announcements</option><option value="giveaways">Giveaways</option><option value="roles">Coin and role recovery</option><option value="colors">Color roles</option></select></label>
    {notice ? <p role="status" className="status-panel mt-3">{notice}</p> : null}
    {report.error || retry.error ? <p role="alert" className="mt-3 text-rose-200">{(report.error ? dashboardError(report.error, "Operations Tools", false) : undefined) || (retry.error ? dashboardError(retry.error, "Operations Tools", true) : undefined)}</p> : null}
    {report.isLoading ? <p role="status">Loading attention records…</p> : null}
    <ul className="mt-4 divide-y divide-white/10">{report.data?.items.map(item => <li className="py-4" key={item.id}>
      <h3 className="font-semibold">{item.title} · {item.status}</h3><p className="muted">{item.detail}</p>
      <p className="muted text-sm">{item.at?.toLocaleString()} · {item.id}</p>
      {item.url ? <a className="button mt-2" href={item.url} target="_blank" rel="noreferrer">Open Discord message</a> : null}
      {item.retry ? <button className="button mt-2" type="button" disabled={retry.isLoading} onClick={() => retry.mutate({ guildId, id: item.id })}>Retry role action</button> : null}
      <button className="button ml-2 mt-2" type="button" disabled={pending} onClick={() => {
        review.reset(); close.reset(); setDialog({ ...item, source, action: 'review' });
      }}>Save review note</button>
      {source !== 'colors' && (item.status === 'FAILED' || (source !== 'giveaways' && item.status === 'UNCERTAIN')) ? <button className="button ml-2 mt-2" type="button" disabled={pending} onClick={() => {
        review.reset(); close.reset(); setDialog({ ...item, source, action: 'close' });
      }}>Close reviewed record</button> : null}
    </li>)}</ul>
    {report.data?.items.length === 0 ? <p className="muted mt-3">No matching records need attention.</p> : null}
    <div className="mt-4 flex gap-3"><button className="button" type="button" disabled={!cursors.length || report.isFetching} onClick={() => setCursors(values => values.slice(0, -1))}>Previous</button>
      <button className="button" type="button" disabled={!report.data?.nextCursor || report.isFetching} onClick={() => { const next = report.data?.nextCursor; if (next) setCursors(values => [...values, next]); }}>Next</button></div>
    {dialog ? <ReviewDialog title={dialog.action === 'close' ? 'Resolve reviewed record' : 'Save a review note'}
      action={dialog.action === 'close' ? 'Mark resolved' : 'Save review note'} pending={pending}
      error={dialog.action === 'close' ? (close.error ? dashboardError(close.error, "Operations Tools", true) : undefined) : (review.error ? dashboardError(review.error, "Operations Tools", true) : undefined)} onClose={() => setDialog(undefined)}
      onSubmit={note => {
        if (dialog.action === 'close' && dialog.source !== 'colors') close.mutate({ guildId, source: dialog.source, id: dialog.id, note });
        else review.mutate({ guildId, source: dialog.source, id: dialog.id, note });
      }}>
      <p className="font-semibold text-slate-100">{dialog.title}</p>
      <p>Status: {dialog.status}</p>
      {dialog.detail ? <p className="break-words">{dialog.detail}</p> : null}
      <p className="break-all text-xs">Record: {dialog.id}</p>
      <p>{dialog.action === 'close' ? 'Confirm you checked Discord and coin history. Marking resolved stops automatic reconciliation for this record.' : 'This saves a note to the activity history. Automatic reconciliation may continue.'}</p>
      <p>No messages will be resent, roles changed, or coins moved.</p>
    </ReviewDialog> : null}
  </section>;
}

export function EconomyInsights({ guildId }: { guildId: string }) {
  const report = trpc.economyReport.insights.useQuery({ guildId }, { retry: false });
  const distribution = report.data?.distribution;
  return <section className="surface mt-6 p-5">
    <h2 className="text-lg font-semibold">Economy insights</h2>
    {report.error ? <p role="alert">{dashboardError(report.error, "Operations Tools", false)}</p> : report.isLoading ? <p role="status">Loading insights…</p> : <>
      {distribution ? <p className="muted mt-2">Shared wallets: {distribution.wallets.toString()} · Total balance: {distribution.total.toString()} · Median: {distribution.median} · Top ten share of positive balances: {distribution.positive > BigInt(0) ? (Number(distribution.topTen) / Number(distribution.positive) * 100).toFixed(1) : '0'}%</p> : null}
      <h3 className="mt-5 font-semibold">Popular items in the last seven days</h3>
      <p className="muted text-sm">Purchases are recorded from this release onward. Earlier demand cannot be reconstructed. First recorded purchase: {report.data?.firstPurchaseAt?.toLocaleString() ?? 'None'}.</p>
      <ul className="mt-2">{report.data?.purchases.map(item => <li key={item.itemId + ':' + item.itemName}>{item.itemName}: {item._count._all} purchases, {item._sum.paid ?? 0} coins</li>)}</ul>
      <h3 className="mt-5 font-semibold">Wallet activity by source, last seven days</h3>
      <ul className="mt-2">{report.data?.activity.map(row => <li key={row.kind}>{row.kind}: {row._count._all} entries, net {(row._sum.delta ?? BigInt(0)).toString()} coins</li>)}</ul>
      <h3 className="mt-5 font-semibold">Largest wallet changes, last seven days</h3>
      <p className="muted text-sm">Review context before drawing conclusions. Large changes are not proof of abuse.</p>
      <ul className="mt-2">{report.data?.largeChanges.map(row => <li key={row.id.toString()}>{row.userDiscordId} · {row.delta.toString()} coins · {row.kind} · {row.createdAt.toLocaleString()}</li>)}</ul>
    </>}
  </section>;
}
