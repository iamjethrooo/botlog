import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useState, type ReactElement } from 'react';
import DashboardLayout from '../../../components/DashboardLayout';
import EconomyTools from '../../../components/EconomyTools/EconomyTools';
import CommunityTools from '../../../components/CommunityTools/CommunityTools';
import { EconomyInsights } from '../../../components/OperationsTools/OperationsTools';
import { requirePageSession } from '../../../shared/get-server-session';
import { signInUrl } from '../../../shared/sign-in-url';
import { trpc } from '../../../utils/trpc';
import type { NextPageWithLayout } from '../../_app';

const metrics = [
  { key: 'created', label: 'Coins created', color: 'bg-emerald-400', text: 'text-emerald-300' },
  { key: 'removed', label: 'Coins removed', color: 'bg-rose-400', text: 'text-rose-300' },
  { key: 'bankIn', label: 'Into the bank', color: 'bg-sky-400', text: 'text-sky-300' },
  { key: 'bankOut', label: 'Out of the bank', color: 'bg-violet-400', text: 'text-violet-300' },
] as const;

const sourceNames: Record<string, string> = {
  starting_cash: 'Starting cash', chat_reward: 'Chat rewards', daily_reward: 'Daily rewards', starboard_reward: 'Starboard rewards',
  community_contribution: 'Community contributions',
  wallet_adjustment: 'Staff wallet adjustments', giveaway_fee: 'Giveaway entry fees', shop_purchase: 'Shop purchases',
  robbery_fine: 'Robbery fines', heist: 'Heist payouts', bail: 'Bail payments', snipe: 'Snipe fees',
  snipe_refund: 'Snipe refunds', starboard_fee: 'Starboard fees', bank_adjustment: 'Staff bank adjustments',
  thieves_bank_adjustment: 'Thieves’ bank adjustments', wallet_closed: 'Closed wallets', bank_closed: 'Closed banks',
};

const numbers = new Intl.NumberFormat('en-PH');
const dates = new Intl.DateTimeFormat('en-PH', { month: 'short', day: 'numeric', timeZone: 'Asia/Manila' });
const recordedDate = new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Manila' });

function weekLabel(monday: string) {
  const start = new Date(monday + 'T00:00:00+08:00');
  const end = new Date(start.getTime() + 6 * 24 * 60 * 60 * 1000);
  return `${dates.format(start)} – ${dates.format(end)}`;
}

const EconomyPage: NextPageWithLayout = () => {
  const { query } = useRouter();
  const guildId = typeof query.guild_id === 'string' ? query.guild_id : '';
  const [selection, setSelection] = useState<{ guildId: string; week: string }>();
  const report = trpc.economyReport.weekly.useQuery({ guildId }, {
    enabled: Boolean(guildId),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: (attempt, error) => attempt < 2 && (
      !error.data || ['TOO_MANY_REQUESTS', 'INTERNAL_SERVER_ERROR', 'TIMEOUT'].includes(error.data.code)
    ),
  });
  const code = report.error?.data?.code;
  const accessError = code === 'UNAUTHORIZED' || code === 'FORBIDDEN';

  if (report.isLoading) return <p className="status-panel" role="status">Loading economy report…</p>;
  if (accessError || !report.data) return (
    <div className="status-panel">
      <p role="alert">{code === 'FORBIDDEN' ? 'Server owner or Administrator permission is required.' :
        code === 'UNAUTHORIZED' ? 'Your Discord sign-in has expired.' :
        code === 'TOO_MANY_REQUESTS' ? 'Discord is limiting access checks. Try again shortly.' :
        'Couldn’t load the economy report. Try again in a moment.'}</p>
      {code === 'UNAUTHORIZED' ? (
        <Link legacyBehavior href={signInUrl(`/dashboard/${guildId}/economy`)}><a className="button mt-3">Sign in again</a></Link>
      ) : code !== 'FORBIDDEN' ? (
        <button className="button mt-3" type="button" disabled={report.isFetching} onClick={() => void report.refetch()}>Try again</button>
      ) : null}
    </div>
  );

  const { firstRecorded, bankBalance, weeks, asOf } = report.data;
  const currentWeek = weeks.at(-1)!;
  const selected = (selection?.guildId === guildId && weeks.find(week => week.week === selection.week)) || currentWeek;
  const largest = Math.max(1, ...weeks.flatMap(week => metrics.map(metric => Number(week[metric.key]))));
  const sources = [...selected.sources].sort((a, b) => (sourceNames[a.kind] ?? a.kind).localeCompare(sourceNames[b.kind] ?? b.kind));

  return (
    <>
      <Head><title>Economy | BBC Bot</title></Head>
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="page-title">Economy</h1>
          <p className="muted mt-2">Weekly coin activity recorded in this server. Wallets are shared across servers.</p>
        </div>
        <dl className="surface px-5 py-3">
          <dt className="muted">Current server bank</dt>
          <dd className="text-xl font-semibold text-white">{numbers.format(bankBalance)} coins</dd>
        </dl>
      </header>
      {report.error ? (
        <div className="status-panel mt-4">
          <p role="status">Couldn’t refresh the report. Showing data from {recordedDate.format(asOf)}.</p>
          <button className="button mt-3" type="button" disabled={report.isFetching} onClick={() => void report.refetch()}>Try again</button>
        </div>
      ) : null}

      {!firstRecorded ? <p className="status-panel mt-6" role="status">No economy activity has been recorded here yet.</p> : (
        <>
          <section aria-labelledby="weekly-economy" className="surface mt-6 p-4 sm:p-6">
            <h2 id="weekly-economy" className="text-lg font-semibold text-white">Weekly coin activity</h2>
            <p className="muted mt-1">Weeks start on Monday, Manila time. First activity recorded {recordedDate.format(firstRecorded)}.</p>
            <ul className="mt-4 flex flex-wrap gap-x-4 gap-y-2 text-xs text-slate-200">
              {metrics.map(metric => (
                <li key={metric.key} className="flex items-center gap-2">
                  <span className={`h-2.5 w-2.5 rounded-sm ${metric.color}`} aria-hidden="true" />{metric.label}
                </li>
              ))}
            </ul>
            <div className="mt-4 overflow-x-auto pb-2">
              <div className="grid min-w-[34rem] grid-cols-8 gap-1" role="group" aria-label="Select a week">
                {weeks.map(week => (
                  <button type="button" key={week.week} aria-pressed={selected.week === week.week}
                    aria-label={`${weekLabel(week.week)}. ${week.recorded
                      ? metrics.map(metric => `${metric.label} ${numbers.format(week[metric.key])}`).join(', ')
                      : 'No recorded history'}`}
                    onClick={() => setSelection({ guildId, week: week.week })}
                    className={`rounded-lg border px-1 pb-2 pt-1 text-xs ${selected.week === week.week
                      ? 'border-indigo-300/50 bg-indigo-300/10 text-white'
                      : 'border-transparent text-slate-300 hover:bg-white/5'}`}>
                    <span className="flex h-28 items-end justify-center gap-1 border-b border-white/15 px-1" aria-hidden="true">
                      {week.recorded ? metrics.map(metric => (
                        <span key={metric.key} className={`w-2.5 rounded-t-sm ${metric.color}`}
                          style={{ height: `${Number(week[metric.key]) / largest * 100}%` }} />
                      )) : <span className="mb-2 text-slate-400">—</span>}
                    </span>
                    <span className="mt-2 block">{dates.format(new Date(week.week + 'T00:00:00+08:00'))}</span>
                  </button>
                ))}
              </div>
            </div>
          </section>

          <section aria-labelledby="week-detail" className="mt-6">
            <h2 id="week-detail" className="text-lg font-semibold text-white">{weekLabel(selected.week)}</h2>
            {!selected.recorded ? <p className="status-panel mt-3">This week predates the recorded activity.</p> : (
              <>
                {selected.week === currentWeek.week || selected.partial ? (
                  <p className="muted mt-1">
                    {selected.partial ? 'Recording began during this week. ' : ''}
                    {selected.week === currentWeek.week ? `Week in progress. Updated ${recordedDate.format(asOf)}.` : ''}
                  </p>
                ) : null}
                <dl className="mt-3 grid grid-cols-2 gap-3 xl:grid-cols-4">
                  {metrics.map(metric => (
                    <div className="surface min-w-0 px-4 py-3" key={metric.key}>
                      <dt className="muted">{metric.label}</dt>
                      <dd className={`break-words text-xl font-semibold tabular-nums ${metric.text}`}>{numbers.format(selected[metric.key])}</dd>
                    </div>
                  ))}
                </dl>
                <p className="muted mt-3">Shop purchases and heist payouts move existing coins. Staff bank adjustments can also create or remove coins.</p>
                {sources.length === 0 ? <p className="status-panel mt-3">No coin movement was recorded this week.</p> : (
                  <div className="surface mt-4 overflow-x-auto">
                    <table className="w-full min-w-[32rem] text-sm tabular-nums">
                      <caption className="sr-only">Coin movement by source</caption>
                      <thead className="border-b border-white/10 text-slate-300">
                        <tr><th scope="col" className="px-4 py-3 text-left">Source</th>
                          {metrics.map(metric => <th key={metric.key} scope="col" className="px-3 py-3 text-right">{metric.label}</th>)}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/10">
                        {sources.map(source => (
                          <tr key={source.kind}>
                            <th scope="row" className="px-4 py-2 text-left font-medium">{sourceNames[source.kind] ?? source.kind}</th>
                            {metrics.map(metric => <td key={metric.key} className="px-3 py-2 text-right">{numbers.format(source[metric.key])}</td>)}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </section>
        </>
      )}
      <EconomyTools key={guildId} guildId={guildId} />
      <CommunityTools key={'community:' + guildId} guildId={guildId} />
      {guildId ? <EconomyInsights key={'insights:' + guildId} guildId={guildId} /> : null}
    </>
  );
};

EconomyPage.getLayout = (page: ReactElement) => <DashboardLayout>{page}</DashboardLayout>;

export const getServerSideProps = requirePageSession;
export default EconomyPage;
