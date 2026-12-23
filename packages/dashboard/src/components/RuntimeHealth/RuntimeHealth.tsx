import { trpc } from '../../utils/trpc';
import Link from 'next/link';

const labels: Record<string, string> = { bot: 'Bot', audio: 'Music connection', database: 'Database', discord: 'Discord connection', redis: 'Music queue storage' };

export default function RuntimeHealth({ guildId, compact = false }: { guildId: string; compact?: boolean }) {
  const health = trpc.guild.getRuntimeHealth.useQuery({ guildId }, { refetchInterval: 30000, retry: false });
  if (compact) {
    const available = !health.error && health.data && Object.values(health.data).every(Boolean);
    const status = health.error ? 'Service status unavailable' : !health.data ? 'Checking services…' : available ? 'All services available' : 'Services need attention';
    return <Link legacyBehavior href={`/dashboard/${guildId}/operations`}><a aria-label={`Service health: ${status}. Open monitoring.`} className={`rounded-full border px-3 py-1.5 text-xs font-semibold ${health.data && available ? 'border-emerald-300/20 text-emerald-200' : 'border-amber-300/30 text-amber-200'}`}>
      <span role="status">{status}</span>
    </a></Link>;
  }
  return <section className="surface mt-6 p-5" aria-labelledby="runtime-health">
    <h2 id="runtime-health" className="text-lg font-semibold text-white">Service health</h2>
    {health.isLoading ? <p className="muted mt-3" role="status">Checking services…</p> : health.error ?
      <p className="muted mt-3" role="alert">Service health could not be checked. Try refreshing.</p> :
      <ul className="mt-3 flex flex-wrap gap-3">{Object.entries(health.data ?? {}).map(([name, ready]) => <li key={name}
        className={'rounded-lg border px-3 py-2 text-sm ' + (ready ? 'border-emerald-300/20 text-emerald-200' : 'border-amber-300/30 text-amber-200')}>
        {labels[name] ?? name}: {ready ? 'Available' : 'Needs attention'}
      </li>)}</ul>}
    <p className="muted mt-3">Checks refresh every 30 seconds while this page is open. Connection checks do not prove that a particular track can play.</p>
  </section>;
}
