import Link from 'next/link';
import { trpc } from '../../utils/trpc';

export default function OverviewAttention({ guildId }: { guildId: string }) {
  const options = { retry: false, refetchInterval: 30000 } as const;
  const schedules = trpc.attention.list.useQuery({ guildId, source: 'schedules' }, options);
  const giveaways = trpc.attention.list.useQuery({ guildId, source: 'giveaways' }, options);
  const roles = trpc.attention.list.useQuery({ guildId, source: 'roles' }, options);
  const colors = trpc.attention.list.useQuery({ guildId, source: 'colors' }, options);
  const reports = [
    { source: 'schedules', label: 'Announcements', report: schedules },
    { source: 'giveaways', label: 'Giveaways', report: giveaways },
    { source: 'roles', label: 'Coin and role recovery', report: roles },
    { source: 'colors', label: 'Color roles', report: colors }
  ];
  const incomplete = reports.some(({ report }) => !report.data || report.error);
  const attention = reports.filter(({ report }) => report.data?.items.length);

  return <section className="surface mt-5 p-5" aria-labelledby="overview-attention">
    <h2 id="overview-attention" className="text-lg font-semibold">Needs attention</h2>
    {attention.length ? <ul className="mt-3 divide-y divide-white/10">{attention.map(({ source, label, report }) => <li key={source}>
      <Link legacyBehavior href={`/dashboard/${guildId}/operations?source=${source}#attention-inbox`}><a className="flex min-h-[44px] items-center justify-between gap-3 rounded-lg py-2 text-sm text-indigo-200 hover:bg-white/5">
        <span>{label}</span><span>{report.data!.items.length}{report.data?.nextCursor ? '+' : ''} to review →</span>
      </a></Link>
    </li>)}</ul> : !incomplete ? <p className="mt-3 text-sm text-emerald-200" role="status">No delivery or recovery records need attention.</p> : null}
    {reports.some(({ report }) => report.isLoading) ? <p className="muted mt-3" role="status">Checking deliveries and recovery…</p> : null}
    {reports.filter(({ report }) => report.error).map(({ source, label, report }) => <div className="mt-3" key={source}>
      <p className="text-sm text-amber-200" role="alert">Couldn’t check {label.toLowerCase()}. Its status is unknown.</p>
      <button className="button mt-2" type="button" disabled={report.isFetching} onClick={() => void report.refetch()}>Retry {label.toLowerCase()}</button>
    </div>)}
  </section>;
}
