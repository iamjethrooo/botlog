import { dashboardError } from '@bbc-bot/node/userErrors.cjs';
import { useRef, useState, type FormEvent } from 'react';
import { trpc } from '../../utils/trpc';
import { zonedScheduleTime } from '@bbc-bot/api/src/scheduleTime';
import ListNavigation from '../ListNavigation/ListNavigation';

function EventRoster({ guildId, id }: { guildId: string; id: string }) {
  const [cursors, setCursors] = useState<string[]>([]);
  const roster = trpc.events.roster.useQuery({ guildId, id, cursor: cursors.at(-1) }, { retry: false });
  const utils = trpc.useContext();
  const mark = trpc.events.attendance.useMutation({ onSuccess: () => { void utils.events.roster.invalidate(); } });
  return <div className="mt-3 border-t border-white/10 pt-3">
    <p className="muted">Record attendance after the event starts. Confirmed attendance can count toward quests.</p>
    {roster.error || mark.error ? <p role="alert">{(roster.error ? dashboardError(roster.error, "Community Activities", false) : undefined) || (mark.error ? dashboardError(mark.error, "Community Activities", true) : undefined)}</p> : null}
    <ul>{roster.data?.members.map(member => <li key={member.userDiscordId} className="flex flex-wrap items-center gap-3 py-2">
      <span>{member.userDiscordId} · {member.response}</span>
      {member.response === 'GOING' ? <button className="button" type="button" disabled={mark.isLoading} onClick={() => mark.mutate({ guildId, id, userId: member.userDiscordId, attended: !member.attendedAt })}>{member.attendedAt ? 'Remove attendance' : 'Mark attended'}</button> : null}
    </li>)}</ul>
    <button className="button" type="button" disabled={!cursors.length || roster.isFetching} onClick={() => setCursors(values => values.slice(0, -1))}>Previous attendees</button>
    <button className="button ml-2" type="button" disabled={!roster.data?.nextCursor || roster.isFetching} onClick={() => { const next = roster.data?.nextCursor; if (next) setCursors(values => [...values, next]); }}>Next attendees</button>
  </div>;
}

function EventBoard({ guildId }: { guildId?: string }) {
  const [view, setView] = useState<'active' | 'history'>('active');
  const [cursors, setCursors] = useState<string[]>([]);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const request = useRef('');
  const report = trpc.events.list.useQuery({ guildId, history: view === 'history', cursor: cursors.at(-1) }, { retry: false });
  const channels = trpc.staff.channels.useQuery({ guildId: guildId ?? '' }, { enabled: Boolean(guildId), retry: false });
  const utils = trpc.useContext();
  const refresh = () => { void utils.events.list.invalidate(); };
  const create = trpc.events.create.useMutation({ onSuccess: refresh });
  const cancel = trpc.events.cancel.useMutation({ onSuccess: refresh });
  const rsvp = trpc.events.rsvp.useMutation({ onSuccess: refresh });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      setError(''); request.current ||= crypto.randomUUID();
      create.mutate({ guildId: guildId!, requestId: request.current, title: String(data.get('title')), description: String(data.get('description')),
        startsAt: zonedScheduleTime(String(data.get('startsAt')), String(data.get('zone'))), capacity: Number(data.get('capacity')),
        channelId: String(data.get('channelId')) || null, reminderMinutes: Number(data.get('reminderMinutes')) });
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Check the event time.'); }
  }
  return <section className="surface mt-6 p-5">
    <h2 className="text-lg font-semibold">Community events</h2>
    <ListNavigation label="Event pages" view={view} onViewChange={next => { setView(next); setCursors([]); setSelected(''); }}
      page={cursors.length + 1} pending={report.isFetching} hasNext={Boolean(report.data?.nextCursor)}
      onPrevious={() => setCursors(values => values.slice(0, -1))} onNext={() => { const next = report.data?.nextCursor; if (next) setCursors(values => [...values, next]); }} />
    {report.error || cancel.error || rsvp.error ? <p role="alert" className="mt-3 text-rose-200">{(report.error ? dashboardError(report.error, "Community Activities", false) : undefined) || (cancel.error ? dashboardError(cancel.error, "Community Activities", true) : undefined) || (rsvp.error ? dashboardError(rsvp.error, "Community Activities", true) : undefined)}</p> : null}
    {report.isLoading ? <p role="status">Loading events…</p> : null}
    <ul className="mt-4 divide-y divide-white/10">{report.data?.events.map(event => <li className="py-4" key={event.id}>
      <h3 className="font-semibold">{event.title}{event.cancelled ? ' · Cancelled' : ''}</h3>
      <p className="muted">{event.description}</p><p className="muted">{event.startsAt.toLocaleString()} · {event.going} going{event.capacity ? ` / ${event.capacity} places` : ''}</p>
      <p className="muted">Your RSVP: {event.rsvps[0]?.response ?? 'Not registered'}</p>
      {event.rsvps[0]?.remindMe ? <p className="muted">Personal Discord DM reminder enabled.</p> : null}
      {!event.cancelled && event.startsAt > new Date() && !guildId ? <div className="mt-2 flex flex-wrap gap-2">{(['GOING','INTERESTED','CANCELLED'] as const).map(response => <button className="button" type="button" key={response} disabled={rsvp.isLoading} onClick={() => rsvp.mutate({ id: event.id, response })}>{response === 'CANCELLED' ? 'Cancel RSVP' : response === 'GOING' ? 'Going' : 'Interested'}</button>)}
        <button className="button" type="button" disabled={rsvp.isLoading} onClick={() => rsvp.mutate({ id: event.id, response: 'GOING', remindMe: true })}>Going + DM reminder</button>
      </div> : null}
      {guildId ? <div className="mt-2 flex gap-2"><button className="button" type="button" onClick={() => setSelected(selected === event.id ? '' : event.id)}>Attendees</button>
        {!event.cancelled ? <button className="button" type="button" disabled={cancel.isLoading} onClick={() => { if (window.confirm('Cancel this event and its pending reminder? An announcement already sending may still arrive.')) cancel.mutate({ guildId, id: event.id }); }}>Cancel event</button> : null}</div> : null}
      {guildId && selected === event.id ? <EventRoster key={event.id} guildId={guildId} id={event.id} /> : null}
    </li>)}</ul>
    {report.data?.events.length === 0 ? <p className="muted mt-3">No events in this view.</p> : null}
    {guildId ? <form className="mt-5 grid gap-3 border-t border-white/10 pt-4" onSubmit={submit}>
      <h3 className="font-semibold">Create an event</h3>
      <fieldset disabled={create.isLoading || create.isSuccess} className="grid gap-3">
        <label className="grid gap-2">Title<input className="field" name="title" required maxLength={100} /></label>
        <label className="grid gap-2">Description<textarea className="field" name="description" maxLength={1000} /></label>
        <label className="grid gap-2">Start date and time<input className="field" type="datetime-local" name="startsAt" required /></label>
        <label className="grid gap-2">IANA time zone<input className="field" name="zone" defaultValue="Asia/Manila" required /></label>
        <label className="grid gap-2">Capacity, 0 for unlimited<input className="field" type="number" name="capacity" defaultValue={0} min={0} max={100000} step={1} required /></label>
        <label className="grid gap-2">Reminder channel<select className="field" name="channelId"><option value="">No announcement</option>{channels.data?.channels.map(channel => <option key={channel.id} value={channel.id}>#{channel.name}</option>)}</select></label>
        <label className="grid gap-2">Minutes before the event<input className="field" type="number" name="reminderMinutes" defaultValue={60} min={1} max={10080} step={1} required /></label>
        <p className="muted">The reminder uses the scheduled delivery system. Mentions do not ping.</p>
        <button className="button button-primary justify-self-start" type="submit">Create event</button>
      </fieldset>
      {error || create.error || channels.error ? <p role="alert" className="text-rose-200">{error || (create.error ? dashboardError(create.error, "Community Activities", true) : undefined) || (channels.error ? dashboardError(channels.error, "Community Activities", false) : undefined)}</p> : null}
      {create.isSuccess ? <><p role="status">Event saved.</p><button className="button justify-self-start" type="button" onClick={() => { create.reset(); request.current = ''; }}>Prepare another event</button></> : null}
    </form> : null}
  </section>;
}

function QuestBoard({ guildId }: { guildId?: string }) {
  const [view, setView] = useState<'active' | 'history'>('active');
  const [cursors, setCursors] = useState<string[]>([]);
  const [error, setError] = useState('');
  const request = useRef('');
  const report = trpc.quests.list.useQuery({ guildId, history: view === 'history', cursor: cursors.at(-1) }, { retry: false });
  const utils = trpc.useContext();
  const refresh = () => { void utils.quests.list.invalidate(); void utils.quests.achievements.invalidate(); void utils.member.overview.invalidate(); void utils.member.history.invalidate(); };
  const create = trpc.quests.create.useMutation({ onSuccess: refresh });
  const toggle = trpc.quests.setEnabled.useMutation({ onSuccess: refresh });
  const claim = trpc.quests.claim.useMutation({ onSuccess: refresh });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const reward = Number(data.get('reward')), maxClaims = Number(data.get('maxClaims'));
    if (!window.confirm(`Create this quest with up to ${reward * maxClaims} newly created coins across ${maxClaims} claims?`)) return;
    try {
      setError(''); request.current ||= crypto.randomUUID();
      create.mutate({ guildId: guildId!, requestId: request.current, title: String(data.get('title')), description: String(data.get('description')),
        metric: String(data.get('metric')) as 'DAILY_CLAIMS' | 'CHAT_REWARDS' | 'CONTRIBUTIONS' | 'EVENT_ATTENDANCE',
        target: Number(data.get('target')), reward, maxClaims,
        endsAt: data.get('endsAt') ? zonedScheduleTime(String(data.get('endsAt')), String(data.get('zone'))) : null });
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Check the quest deadline.'); }
  }
  return <section className="surface mt-6 p-5">
    <h2 className="text-lg font-semibold">Quests</h2><p className="muted mt-2">Progress starts when a quest is created. Claims are voluntary and can be made once per quest.</p>
    <ListNavigation label="Quest pages" view={view} onViewChange={next => { setView(next); setCursors([]); }} page={cursors.length + 1}
      pending={report.isFetching} hasNext={Boolean(report.data?.nextCursor)} onPrevious={() => setCursors(values => values.slice(0, -1))}
      onNext={() => { const next = report.data?.nextCursor; if (next) setCursors(values => [...values, next]); }} />
    {report.error || toggle.error || claim.error ? <p role="alert" className="mt-3 text-rose-200">{(report.error ? dashboardError(report.error, "Community Activities", false) : undefined) || (toggle.error ? dashboardError(toggle.error, "Community Activities", true) : undefined) || (claim.error ? dashboardError(claim.error, "Community Activities", true) : undefined)}</p> : null}
    {claim.isSuccess ? <p role="status" className="mt-3">Achievement saved. Reward: {claim.data.reward} coins.</p> : null}
    <ul className="mt-4 divide-y divide-white/10">{report.data?.quests.map(quest => <li className="py-4" key={quest.id}>
      <h3 className="font-semibold">{quest.title}</h3><p className="muted">{quest.description}</p>
      <p className="muted">{quest.metric} · {quest.progress === null ? `Target ${quest.target}` : `${quest.progress} / ${quest.target}`} · {quest.reward} coins · {quest._count.claims} / {quest.maxClaims} claimed</p>
      <p className="muted">{quest.endsAt ? `Deadline: ${quest.endsAt.toLocaleString()}` : 'No deadline'}</p>
      {guildId ? <button className="button mt-2" type="button" disabled={toggle.isLoading} onClick={() => toggle.mutate({ guildId, id: quest.id, enabled: !quest.enabled })}>{quest.enabled ? 'Pause quest' : 'Resume quest'}</button>
        : quest.claim ? <p className="mt-2">Achievement earned.</p> : <button className="button mt-2" type="button" disabled={claim.isLoading || (quest.progress ?? 0) < quest.target || !quest.enabled || view === 'history' || quest._count.claims >= quest.maxClaims} onClick={() => claim.mutate({ id: quest.id })}>Claim achievement</button>}
    </li>)}</ul>
    {report.data?.quests.length === 0 ? <p className="muted mt-3">No quests in this view.</p> : null}
    {guildId ? <form className="mt-5 border-t border-white/10 pt-4" onSubmit={submit}>
      <h3 className="font-semibold">Create a quest</h3><fieldset disabled={create.isLoading || create.isSuccess} className="mt-3 grid gap-3">
        <label className="grid gap-2">Title<input className="field" name="title" required maxLength={100} /></label>
        <label className="grid gap-2">Description<textarea className="field" name="description" maxLength={1000} /></label>
        <label className="grid gap-2">Progress measured<select className="field" name="metric"><option value="DAILY_CLAIMS">Daily reward claims</option><option value="CHAT_REWARDS">Rewarded chat messages</option><option value="CONTRIBUTIONS">Coins contributed to community goals</option><option value="EVENT_ATTENDANCE">Staff-confirmed event attendance</option></select></label>
        <label className="grid gap-2">Target<input className="field" type="number" name="target" defaultValue={1} min={1} max={2147483647} step={1} required /></label>
        <label className="grid gap-2">Coins per completed claim, 0 for achievement only<input className="field" type="number" name="reward" defaultValue={0} min={0} max={2147483647} step={1} required /></label>
        <label className="grid gap-2">Maximum rewarded members<input className="field" type="number" name="maxClaims" defaultValue={100} min={1} max={10000} step={1} required /></label>
        <label className="grid gap-2">Optional deadline<input className="field" type="datetime-local" name="endsAt" /></label>
        <label className="grid gap-2">Deadline time zone<input className="field" name="zone" defaultValue="Asia/Manila" required /></label>
        <button className="button button-primary justify-self-start" type="submit">Review and create quest</button>
      </fieldset>
      {error || create.error ? <p role="alert" className="mt-3 text-rose-200">{error || (create.error ? dashboardError(create.error, "Community Activities", true) : undefined)}</p> : null}
      {create.isSuccess ? <><p role="status" className="mt-3">Quest saved.</p><button className="button mt-2" type="button" onClick={() => { create.reset(); request.current = ''; }}>Prepare another quest</button></> : null}
    </form> : null}
  </section>;
}

function Achievements() {
  const [cursors, setCursors] = useState<string[]>([]);
  const report = trpc.quests.achievements.useQuery({ cursor: cursors.at(-1) }, { retry: false });
  return <section className="surface mt-6 p-5"><h2 className="text-lg font-semibold">My achievements</h2>
    {report.error ? <p role="alert">{dashboardError(report.error, "Community Activities", false)}</p> : null}
    <ul className="mt-3">{report.data?.claims.map(claim => <li className="py-2" key={claim.questId}>{claim.title} · {claim.reward} coins · {claim.claimedAt.toLocaleString()}</li>)}</ul>
    {report.data?.claims.length === 0 ? <p className="muted mt-3">Complete and claim a quest to earn an achievement.</p> : null}
    <button className="button mt-3" type="button" disabled={!cursors.length || report.isFetching} onClick={() => setCursors(values => values.slice(0, -1))}>Previous</button>
    <button className="button ml-2 mt-3" type="button" disabled={!report.data?.nextCursor || report.isFetching} onClick={() => { const next = report.data?.nextCursor; if (next) setCursors(values => [...values, next]); }}>Next</button>
  </section>;
}

export default function CommunityActivities({ guildId, eventsOnly = false }: { guildId?: string; eventsOnly?: boolean }) {
  return <><EventBoard guildId={guildId} />{!eventsOnly ? <QuestBoard guildId={guildId} /> : null}{!guildId ? <Achievements /> : null}</>;
}
