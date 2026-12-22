import type { DashboardActivityKind, Prisma } from '@prisma/client';
import { trpc } from '../../utils/trpc';
import { useState } from 'react';

const dateTime = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Manila' });
const labels: Record<DashboardActivityKind, string> = {
  COMMAND_TOGGLE: 'Command availability changed',
  COMMAND_PERMISSIONS: 'Role permissions changed',
  VOICE_HUB: 'Voice hub changed',
  WELCOME_SETTINGS: 'Welcome settings changed',
  ECONOMY_SETTINGS: 'Economy settings changed',
  ITEM_CHANGE: 'Shop item changed',
  GIVEAWAY_CHANGE: 'Giveaway changed',
  SCHEDULE_CHANGE: 'Schedule changed', RECOVERY_CHANGE: 'Recovery action', COMMUNITY_CHANGE: 'Community goal changed', OPERATOR_SETTINGS: 'Operator settings changed',
};

function isSnapshot(value: Prisma.JsonValue): value is Prisma.JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function describeSnapshot(kind: DashboardActivityKind, value: Prisma.JsonValue, guildId: string): string[] {
  if (!isSnapshot(value)) return ['This activity entry has no readable saved details.'];

  switch (kind) {
    case 'WELCOME_SETTINGS':
    case 'ECONOMY_SETTINGS':
    case 'ITEM_CHANGE':
    case 'GIVEAWAY_CHANGE':
    case 'SCHEDULE_CHANGE':
    case 'RECOVERY_CHANGE':
    case 'COMMUNITY_CHANGE':
    case 'OPERATOR_SETTINGS':
      return Object.entries(value).map(([name, detail]) => name + ': ' + (detail === null ? 'None' : String(detail)));
    case 'COMMAND_TOGGLE':
      return typeof value.enabled === 'boolean' ? [value.enabled ? 'Enabled' : 'Disabled'] : ['This activity entry has no readable saved details.'];
    case 'COMMAND_PERMISSIONS': {
      const { roles } = value;
      if (!Array.isArray(roles)) return ['This activity entry has no readable saved details.'];
      if (!roles.length) return ['No explicit role rules'];
      return roles.map(role => {
        if (!isSnapshot(role) || typeof role.id !== 'string' || typeof role.allowed !== 'boolean') {
          return 'This activity entry has no readable saved role details.';
        }
        const name = role.id === guildId ? '@everyone' : `Role ${role.id}`;
        return `${name}: ${role.allowed ? 'Allowed' : 'Denied'}`;
      });
    }
    case 'VOICE_HUB': {
      const { hub, hubChannel } = value;
      if ((hub !== null && typeof hub !== 'string') ||
        (hubChannel !== null && typeof hubChannel !== 'string')) return ['This activity entry has no readable saved details.'];
      const lines = [hub && hubChannel ? 'Enabled' : hub || hubChannel ? 'Setup incomplete' : 'Disabled'];
      if (hubChannel) lines.push(`Voice channel: ${hubChannel}`);
      if (hub) lines.push(`Category: ${hub}`);
      return lines;
    }
  }
}

export default function ServerActivity({ guildId, compact = false }: { guildId: string; compact?: boolean }) {
  const [expanded, setExpanded] = useState(!compact);
  const [cursors, setCursors] = useState<{ at: Date; id: number }[]>([]);
  const [kind, setKind] = useState<DashboardActivityKind | ''>('');
  const [search, setSearch] = useState('');
  const { data, error, isLoading, isFetching, refetch } = trpc.guild.getRecentActivity.useQuery(
    { guildId, cursor: cursors.at(-1), kind: kind || undefined, search: search || undefined },
    { refetchOnWindowFocus: false, retry: false }
  );

  return (
    <section className="surface mt-6 p-5 sm:p-6" aria-labelledby="activity-heading">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-white" id="activity-heading">Recent activity</h2>
        {compact ? <button className="button" type="button" aria-expanded={expanded} onClick={() => { setExpanded(!expanded); setCursors([]); setKind(''); setSearch(''); }}>{expanded ? 'Show recent only' : 'View full activity'}</button> : null}
      </div>
      <p className="muted mt-1">{expanded ? 'Dashboard changes, 25 per page.' : 'Latest five dashboard changes.'} Times are in Manila.</p>
      {expanded ? <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <label className="grid gap-2 text-sm text-white">Change type
          <select className="field" value={kind} onChange={event => { setKind(event.target.value as DashboardActivityKind | ''); setCursors([]); }}>
            <option value="">All changes</option>{Object.entries(labels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
          </select>
        </label>
        <label className="grid gap-2 text-sm text-white">Search actor name or Discord ID
          <input className="field" type="search" maxLength={100} value={search} onChange={event => { setSearch(event.target.value); setCursors([]); }} />
        </label>
      </div> : null}
      {isLoading ? (
        <p className="muted mt-4" role="status">Loading activity…</p>
      ) : error ? (
        <div className="mt-4">
          <p className="muted" role="alert">Couldn’t load activity for this server.</p>
          <button className="button mt-3" type="button" disabled={isFetching} onClick={() => void refetch()}>Try again</button>
        </div>
      ) : data?.length ? (
        <ol className="mt-4 divide-y divide-white/10 border-t border-white/10">
          {(expanded ? data : data.slice(0, 5)).map(event => (
            <li className="py-3" key={event.id}>
              <details>
                <summary className="cursor-pointer rounded-md py-1 text-sm font-semibold text-indigo-200">
                  {labels[event.kind]}{event.commandName ? ` · ${event.commandName}` : ''}
                  <span className="muted mt-1 block break-words font-normal">
                    <span title={event.actorDiscordId}>{event.actorName || `Discord user ${event.actorDiscordId}`}</span>
                    {' · '}
                    <time dateTime={event.createdAt.toISOString()}>{dateTime.format(event.createdAt)} Manila</time>
                  </span>
                </summary>
                <dl className="mt-3 grid gap-3 sm:grid-cols-2">
                  {([['Before', event.before], ['After', event.after]] as const).map(([label, snapshot]) => (
                    <div className="min-w-0 rounded-xl bg-white/5 p-3" key={label}>
                      <dt className="text-xs font-semibold uppercase tracking-wide text-slate-300">{label}</dt>
                      <dd className="mt-1">
                        <ul className="space-y-1 break-words text-sm text-slate-100">
                          {describeSnapshot(event.kind, snapshot, guildId).map((line, index) => <li key={`${index}-${line}`}>{line}</li>)}
                        </ul>
                      </dd>
                    </div>
                  ))}
                </dl>
              </details>
            </li>
          ))}
        </ol>
      ) : <p className="muted mt-4">No dashboard changes have been recorded yet.</p>}
      {expanded ? <div className="mt-4 flex gap-3">
        <button className="button" type="button" disabled={!cursors.length || isFetching} onClick={() => setCursors(values => values.slice(0, -1))}>Newer</button>
        <button className="button" type="button" disabled={data?.length !== 25 || isFetching} onClick={() => {
          const last = data?.at(-1); if (last) setCursors(values => [...values, { at: last.createdAt, id: last.id }]);
        }}>Older</button>
      </div> : null}
    </section>
  );
}
