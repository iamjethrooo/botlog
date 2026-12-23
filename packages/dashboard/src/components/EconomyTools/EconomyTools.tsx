import { dashboardError } from '@bbc-bot/node/userErrors.cjs';
import { useState, type FormEvent } from 'react';
import { trpc } from '../../utils/trpc';
import FormActions from '../FormActions/FormActions';
import { useUnsavedChanges } from '../UnsavedChanges/UnsavedChanges';

const dates = new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Manila' });

export default function EconomyTools({ guildId }: { guildId: string }) {
  const settings = trpc.economyReport.settings.useQuery({ guildId }, { retry: false });
  const [daily, setDaily] = useState<string>();
  const dirty = daily !== undefined && daily !== String(settings.data?.dailyReward ?? 0);
  useUnsavedChanges(dirty);
  const [userId, setUserId] = useState('');
  const [lookup, setLookup] = useState('');
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const history = trpc.economyReport.history.useQuery({ guildId, userId: lookup, cursor }, { enabled: /^\d{17,20}$/.test(lookup), retry: false, keepPreviousData: true });
  const utils = trpc.useContext();
  const save = trpc.economyReport.saveSettings.useMutation({ onSuccess: () => { void utils.economyReport.settings.invalidate({ guildId }); setDaily(undefined); } });
  function submit(event: FormEvent) {
    event.preventDefault();
    save.mutate({ guildId, dailyReward: Number(daily) });
  }
  return <div className="mt-6 grid gap-6">
    <section className="surface p-5">
      <h2 className="text-lg font-semibold text-white">Daily rewards</h2>
      <p className="muted mt-2">One claim per person each Manila calendar day. Zero disables rewards. Wallets and shop items are shared.</p>
      {settings.isLoading ? <p role="status" className="muted mt-3">Loading settings…</p> : settings.error ? <p role="alert" className="muted mt-3">{dashboardError(settings.error, "Economy Tools", false)}</p> :
        <form onSubmit={submit} className="mt-4 flex flex-wrap items-end gap-3">
          <label className="grid gap-2 text-sm text-white">Coins per day
            <input className="field" type="number" min={0} max={2147483647} step={1} required disabled={save.isLoading} value={daily ?? String(settings.data?.dailyReward ?? 0)}
              onChange={event => setDaily(event.target.value)} />
          </label>
          <FormActions dirty={dirty} saving={save.isLoading} saved={save.isSuccess} label="Save daily reward" onDiscard={() => { setDaily(undefined); save.reset(); }} />
        </form>}
      {save.error ? <p className="mt-3 text-rose-200" role="alert">{dashboardError(save.error, "Economy Tools", true)}</p> : null}
    </section>
    <section className="surface p-5">
      <h2 className="text-lg font-semibold text-white">Member coin history</h2>
      <p className="muted mt-2">Recorded balance changes from the history migration onward. Earlier activity cannot be reconstructed. Times are in Manila.</p>
      <form className="mt-4 flex flex-wrap items-end gap-3" onSubmit={event => { event.preventDefault(); setLookup(userId.trim()); setCursors([]); }}>
        <label className="grid gap-2 text-sm text-white">Discord user ID
          <input className="field" value={userId} onChange={event => setUserId(event.target.value)} pattern="[0-9]{17,20}" required />
        </label>
        <button className="button" type="submit">View history</button>
      </form>
      {history.isFetching ? <p className="muted mt-4" role="status">Loading history…</p> : null}
      {history.error ? <p className="mt-4 text-rose-200" role="alert">{dashboardError(history.error, "Economy Tools", false)}</p> : null}
      {history.data ? <div className="mt-4 overflow-x-auto">
        <table className="w-full text-left text-sm text-slate-200">
          <caption className="sr-only">Coin history for Discord user {lookup}</caption>
          <thead><tr>{['When', 'Reason', 'Change', 'Balance', 'Changed by', 'Related event'].map(label => <th className="p-2" scope="col" key={label}>{label}</th>)}</tr></thead>
          <tbody>{history.data.entries.map(entry => <tr className="border-t border-white/10" key={entry.id.toString()}>
            <td className="p-2">{dates.format(entry.createdAt)}</td><td className="p-2">{entry.kind.replaceAll('_', ' ')}</td>
            <td className="p-2">{entry.delta > 0 ? '+' : ''}{entry.delta.toString()}</td><td className="p-2">{entry.balance}</td>
            <td className="p-2 break-all">{entry.actorDiscordId ?? 'Not recorded'}</td>
            <td className="p-2 break-all">{entry.eventId ?? 'Not recorded'}</td>
          </tr>)}</tbody>
        </table>
        {!history.data.entries.length ? <p className="muted p-2">No recorded changes for this member.</p> : null}
        <div className="mt-3 flex gap-3">
          <button className="button" disabled={!cursors.length || history.isFetching} onClick={() => setCursors(values => values.slice(0, -1))} type="button">Newer</button>
          <button className="button" disabled={!history.data.nextCursor || history.isFetching} onClick={() => { if (history.data?.nextCursor) setCursors(values => [...values, history.data!.nextCursor!]); }} type="button">Older</button>
        </div>
      </div> : null}
    </section>
  </div>;
}
