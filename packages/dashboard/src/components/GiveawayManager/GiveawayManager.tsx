import { dashboardError } from '@bbc-bot/node/userErrors.cjs';
import { useState, type FormEvent } from 'react';
import { trpc } from '../../utils/trpc';

function Participants({ guildId, giveawayId }: { guildId: string; giveawayId: string }) {
  const [cursors, setCursors] = useState<string[]>([]);
  const report = trpc.giveaway.participantsPage.useQuery({ guildId, giveawayId, cursor: cursors.at(-1) }, { retry: false });
  return <div className="mt-4 rounded-xl border border-white/10 p-3">
    <h3 className="text-sm font-semibold text-white">Participants</h3>
    {report.isLoading ? <p className="muted" role="status">Loading participants…</p> : report.error ? <p role="alert">{dashboardError(report.error, "Giveaway Manager", false)}</p> :
      <ul className="muted mt-2 space-y-1">{report.data?.participants.map(person => <li key={person.userDiscordId}>{person.userDiscordId}: {person._count._all} ticket(s)</li>)}</ul>}
    {report.data?.participants.length === 0 ? <p className="muted">No entries yet.</p> : null}
    <div className="mt-3 flex gap-2">
      <button className="button" type="button" disabled={!cursors.length} onClick={() => setCursors(values => values.slice(0, -1))}>Previous</button>
      <button className="button" type="button" disabled={!report.data?.nextCursor} onClick={() => { if (report.data?.nextCursor) setCursors(values => [...values, report.data!.nextCursor!]); }}>Next</button>
    </div>
  </div>;
}

export default function GiveawayManager({ guildId }: { guildId: string }) {
  const [status, setStatus] = useState<'all' | 'active' | 'ended'>('all');
  const [cursors, setCursors] = useState<string[]>([]);
  const [expanded, setExpanded] = useState('');
  const [requestId, setRequestId] = useState('');
  const [notice, setNotice] = useState('');
  const [rerollRequests, setRerollRequests] = useState<Record<string, string>>({});
  const [queuedRerolls, setQueuedRerolls] = useState<Record<string, boolean>>({});
  const channels = trpc.staff.channels.useQuery({ guildId }, { retry: false });
  const list = trpc.giveaway.management.useQuery({ guildId, status, cursor: cursors.at(-1) }, { refetchInterval: 30000, retry: false });
  const utils = trpc.useContext();
  const refresh = () => { void utils.giveaway.management.invalidate(); void utils.guild.getRecentActivity.invalidate(); };
  const create = trpc.giveaway.queueCreate.useMutation({ onSuccess: () => { setNotice('Giveaway queued. The bot normally publishes it within 30 seconds.'); refresh(); } });
  const end = trpc.giveaway.requestEnd.useMutation({ onSuccess: () => { setNotice('The bot will finish this giveaway shortly.'); refresh(); } });
  const reroll = trpc.giveaway.queueReroll.useMutation({ onSuccess: (_result, input) => { setQueuedRerolls(values => ({ ...values, [input.giveawayId]: true })); setNotice('Reroll queued. Review its saved status before requesting another.'); refresh(); } });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const id = requestId || crypto.randomUUID();
    setRequestId(id);
    create.mutate({ guildId, requestId: id, channelId: String(form.get('channel')), prize: String(form.get('prize')),
      endsAt: new Date(String(form.get('endsAt'))), entryFee: Number(form.get('entryFee')),
      numOfWinners: Number(form.get('winners')), maxEntriesPerUser: Number(form.get('entries')) });
  }
  const error = create.error || end.error || reroll.error;
  return <div className="mt-6 grid gap-6">
    <form id="giveaway-create" className="surface grid scroll-mt-5 gap-4 p-5" onSubmit={submit}>
      <h2 className="text-lg font-semibold text-white">Create a giveaway</h2>
      <p className="muted">Choose a channel and an end time in your device’s local time. The bot handles publishing and winner announcements.</p>
      <label className="grid gap-2 text-sm text-white">Prize<input className="field" name="prize" required maxLength={256} /></label>
      <label className="grid gap-2 text-sm text-white">Channel<select className="field" name="channel" required defaultValue="">
        <option value="" disabled>Choose a text channel</option>{channels.data?.channels.map(channel => <option key={channel.id} value={channel.id}>#{channel.name}</option>)}
      </select></label>
      {channels.error ? <p role="alert" className="text-rose-200">{dashboardError(channels.error, "Giveaway Manager", false)}</p> : null}
      <label className="grid gap-2 text-sm text-white">End time<input className="field" type="datetime-local" name="endsAt" required /></label>
      <div className="grid gap-4 sm:grid-cols-3">
        <label className="grid gap-2 text-sm text-white">Entry fee<input className="field" name="entryFee" type="number" min={0} max={2147483647} step={1} defaultValue={0} required /></label>
        <label className="grid gap-2 text-sm text-white">Winners<input className="field" name="winners" type="number" min={1} max={100} step={1} defaultValue={1} required /></label>
        <label className="grid gap-2 text-sm text-white">Tickets per person<input className="field" name="entries" type="number" min={1} max={2147483647} step={1} defaultValue={1} required /></label>
      </div>
      <div className="flex flex-wrap gap-3">
        <button className="button button-primary" disabled={create.isLoading || create.isSuccess || !channels.data} type="submit">{create.isLoading ? 'Queuing…' : 'Queue giveaway'}</button>
        {create.isSuccess ? <button className="button" type="button" onClick={() => { create.reset(); setRequestId(''); setNotice(''); }}>Prepare another giveaway</button> : null}
      </div>
      <p className="muted">After an uncertain response, retry this same form before preparing another giveaway.</p>
    </form>
    {notice ? <p role="status" className="status-panel">{notice}</p> : null}
    {error ? <p role="alert" className="status-panel">{dashboardError(error, "Giveaway Manager", false)}</p> : null}
    <section className="surface p-5">
      <h2 className="text-lg font-semibold text-white">Giveaway requests</h2>
      <p className="muted mt-2">Saved delivery states prevent automatic duplicate announcements. Uncertain deliveries need a channel check.</p>
      <ul className="mt-3 space-y-2">{list.data?.requests.map(request => <li key={request.id} className="text-sm text-slate-200">
        {request.action}: {request.status}{request.error ? ' · ' + request.error : ''}
      </li>)}</ul>
      {list.data?.requests.length === 0 ? <p className="muted mt-3">No dashboard requests yet.</p> : null}
    </section>
    <section className="surface p-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h2 className="text-lg font-semibold text-white">Giveaways</h2>
        <label className="grid gap-2 text-sm text-white">Show<select className="field" value={status} onChange={event => { setStatus(event.target.value as typeof status); setCursors([]); }}>
          <option value="all">All</option><option value="active">Active</option><option value="ended">Ended</option>
        </select></label>
      </div>
      {list.isLoading ? <p className="muted mt-4" role="status">Loading giveaways…</p> : list.error ? <p role="alert" className="text-rose-200 mt-4">{dashboardError(list.error, "Giveaway Manager", false)}</p> :
        <ul className="mt-4 divide-y divide-white/10">{list.data?.giveaways.map(giveaway => <li key={giveaway.giveawayId} className="py-4">
          <h3 className="font-semibold text-white">{giveaway.prize}</h3>
          <p className="muted mt-1">{giveaway.ended ? 'Ended' : 'Active'} · {giveaway._count.entries} tickets · {giveaway.numOfWinners} winner(s)</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {giveaway.channelId ? <a className="button" href={'https://discord.com/channels/' + guildId + '/' + giveaway.channelId + '/' + giveaway.messageId} target="_blank" rel="noreferrer">Open in Discord</a> : null}
            <button className="button" type="button" onClick={() => setExpanded(value => value === giveaway.giveawayId ? '' : giveaway.giveawayId)}>Participants</button>
            {giveaway.ended ? <button className="button" type="button" disabled={reroll.isLoading || queuedRerolls[giveaway.giveawayId]}
              onClick={() => { if (!window.confirm('Choose and announce new winners for this giveaway?')) return; const id = rerollRequests[giveaway.giveawayId] || crypto.randomUUID(); setRerollRequests(values => ({ ...values, [giveaway.giveawayId]: id })); reroll.mutate({ guildId, giveawayId: giveaway.giveawayId, requestId: id }); }}>{queuedRerolls[giveaway.giveawayId] ? 'Reroll queued' : rerollRequests[giveaway.giveawayId] ? 'Retry reroll request' : 'Reroll winners'}</button> :
              <button className="button" type="button" disabled={end.isLoading} onClick={() => { if (window.confirm('End this giveaway now and draw winners?')) end.mutate({ guildId, giveawayId: giveaway.giveawayId }); }}>End now</button>}
          </div>
          {expanded === giveaway.giveawayId ? <Participants key={giveaway.giveawayId} guildId={guildId} giveawayId={giveaway.giveawayId} /> : null}
        </li>)}</ul>}
      {list.data?.giveaways.length === 0 ? <p className="muted mt-4">No giveaways match this filter.</p> : null}
      <div className="mt-4 flex gap-3">
        <button className="button" type="button" disabled={!cursors.length} onClick={() => setCursors(values => values.slice(0, -1))}>Newer</button>
        <button className="button" type="button" disabled={!list.data?.nextCursor} onClick={() => { if (list.data?.nextCursor) setCursors(values => [...values, list.data!.nextCursor!]); }}>Older</button>
      </div>
    </section>
  </div>;
}
