import { dashboardError } from '@bbc-bot/node/userErrors.cjs';
import { useRef, useState } from 'react';
import { trpc } from '../../utils/trpc';

export default function MemberShop() {
  const [cursors, setCursors] = useState<number[]>([]);
  const [requests, setRequests] = useState<Record<number, { requestId: string; expectedPrice: number }>>({});
  const dailyRequest = useRef('');
  const shop = trpc.member.shop.useQuery({ cursor: cursors.at(-1) }, { retry: false });
  const utils = trpc.useContext();
  const refresh = () => {
    void utils.member.shop.invalidate();
    void utils.member.overview.invalidate();
    void utils.member.history.invalidate();
    void utils.member.inventory.invalidate();
  };
  const daily = trpc.member.claimDaily.useMutation({ onSuccess: refresh });
  const buy = trpc.member.buy.useMutation({ onSuccess: refresh });
  return <section className="surface mt-6 p-5">
    <h2 className="text-lg font-semibold">Daily reward and shop</h2>
    <p className="muted mt-2">Prices are checked again when you buy. Paid role deliveries may take up to 30 seconds.</p>
    <button className="button mt-3" type="button" disabled={daily.isLoading} onClick={() => {
      dailyRequest.current ||= crypto.randomUUID();
      daily.mutate({ requestId: dailyRequest.current });
    }}>{daily.isLoading ? 'Claiming…' : 'Claim daily reward'}</button>
    {daily.data ? <p role="status" className="mt-2">{daily.data.status === 'disabled' ? 'Daily rewards are disabled.' : daily.data.status === 'already_claimed' ? 'Already claimed today.' : `Claimed ${daily.data.amount} coins.`}</p> : null}
    {shop.error || daily.error || buy.error ? <p role="alert" className="mt-3 text-rose-200">{(shop.error ? dashboardError(shop.error, "Member Shop", false) : undefined) || (daily.error ? dashboardError(daily.error, "Member Shop", true) : undefined) || (buy.error ? dashboardError(buy.error, "Member Shop", true) : undefined)} Check history after an uncertain purchase or daily claim before repeating that action.</p> : null}
    {buy.data ? <p role="status" className="mt-3">Purchase saved: {buy.data.item.name}, {buy.data.buyPrice} coins. {buy.data.deliveryId ? 'Role delivery is queued.' : ''}</p> : null}
    {shop.isLoading ? <p role="status">Loading shop…</p> : null}
    <ul className="mt-4 divide-y divide-white/10">{shop.data?.items.map(item => <li className="py-4" key={item.id}>
      <h3 className="font-semibold">{item.emoji} {item.name}</h3>
      <p className="muted">{item.description}</p>
      <p className="muted">{item.price} coins {item.percentage ? `(${item.buyPrice}% of your balance)` : ''} · {item.stock < 0 ? 'Unlimited stock' : `${item.stock} remaining`}</p>
      <button className="button mt-2" type="button" disabled={buy.isLoading || (item.stock === 0 && !requests[item.id])} onClick={() => {
        const saved = requests[item.id];
        if (!window.confirm(`${saved ? 'Retry the same purchase of' : 'Buy'} ${item.name} for ${saved?.expectedPrice ?? item.price} coins?`)) return;
        const request = saved ?? { requestId: crypto.randomUUID(), expectedPrice: item.price };
        setRequests(values => ({ ...values, [item.id]: request }));
        buy.mutate({ ...request, itemId: item.id });
      }}>{requests[item.id] ? 'Retry same purchase' : 'Buy'}</button>
      {requests[item.id] ? <button className="button ml-2 mt-2" type="button" disabled={buy.isLoading} onClick={() => {
        if (window.confirm('Check your coin history and inventory first. Start a new purchase only after confirming the previous result.')) {
          setRequests(values => { const next = { ...values }; delete next[item.id]; return next; });
          buy.reset(); refresh();
        }
      }}>Prepare another purchase</button> : null}
    </li>)}</ul>
    {shop.data?.items.length === 0 ? <p className="muted">No items on this page.</p> : null}
    <div className="mt-4 flex gap-3">
      <button className="button" type="button" disabled={!cursors.length || shop.isFetching} onClick={() => setCursors(values => values.slice(0, -1))}>Previous</button>
      <button className="button" type="button" disabled={!shop.data?.nextCursor || shop.isFetching} onClick={() => {
        const next = shop.data?.nextCursor; if (next) setCursors(values => [...values, next]);
      }}>Next</button>
    </div>
  </section>;
}
