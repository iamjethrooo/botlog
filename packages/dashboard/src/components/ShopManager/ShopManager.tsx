import { dashboardError } from '@bbc-bot/node/userErrors.cjs';
import { useEffect, useState, type FormEvent } from 'react';
import { trpc } from '../../utils/trpc';
import FormActions from '../FormActions/FormActions';
import ResourcePicker from '../ResourcePicker/ResourcePicker';
import { useUnsavedChanges } from '../UnsavedChanges/UnsavedChanges';

type ItemDraft = { id?: number; name: string; description: string; emoji: string; buyPrice: number; stock: number; stackable: boolean; consumable: boolean; percentage: boolean; roleGiven: string };
const empty: ItemDraft = { name: '', description: '', emoji: '', buyPrice: 0, stock: 0, stackable: false, consumable: true, percentage: false, roleGiven: '' };

function ItemEditor({ guildId, item, onSaved, roleRewards, onDirtyChange, onSavingChange }: { guildId: string; item: ItemDraft; onSaved: (item: ItemDraft) => void; roleRewards: boolean; onDirtyChange: (dirty: boolean) => void; onSavingChange: (saving: boolean) => void }) {
  const [draft, setDraft] = useState(item);
  const dirty = JSON.stringify(draft) !== JSON.stringify(item);
  useUnsavedChanges(dirty);
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);
  const roles = trpc.guild.getRoles.useQuery({ guildId }, { enabled: roleRewards, retry: false });
  const save = trpc.item.save.useMutation({ onSuccess: saved => onSaved({ ...saved, emoji: saved.emoji ?? '', description: saved.description ?? '', roleGiven: saved.roleGiven ?? '' }) });
  useEffect(() => { onSavingChange(save.isLoading); }, [save.isLoading, onSavingChange]);
  function submit(event: FormEvent) { event.preventDefault(); save.mutate({ guildId, ...draft }); }
  return <form className="surface grid gap-4 p-5" onSubmit={submit}>
    <h2 className="text-lg font-semibold text-white">{item.id ? 'Edit item #' + item.id : 'Create an item'}</h2>
    <p className="muted">Changes affect the shared shop. Renaming a special item keeps its behavior and existing inventory.</p>
    <fieldset className="grid gap-4" disabled={save.isLoading}>
    {(['name', 'emoji', 'description'] as const).map(field => <label className="grid gap-2 text-sm text-white" key={field}>
      {{ name: 'Name', emoji: 'Emoji', description: 'Description' }[field]}
      <input className="field" required={field === 'name'} maxLength={field === 'description' ? 2000 : 100} value={draft[field]}
        onChange={event => setDraft(value => ({ ...value, [field]: event.target.value }))} />
    </label>)}
    {roleRewards ? <ResourcePicker label="Reward role (optional)" value={draft.roleGiven}
      options={roles.data?.roles.filter(role => !role.managed && role.id !== guildId).map(role => ({ id: role.id, name: `@${role.name}` })) ?? []}
      disabled={!roles.data} onChange={roleGiven => setDraft({ ...draft, roleGiven })} /> : null}
    {roleRewards && roles.error ? <p role="alert" className="text-sm text-rose-200">Couldn’t load reward roles. {dashboardError(roles.error, "Shop Manager", false)}</p> : null}
    <div className="grid gap-4 sm:grid-cols-2">{(['buyPrice', 'stock'] as const).map(field => <label className="grid gap-2 text-sm text-white" key={field}>
      {field === 'buyPrice' ? 'Price (coins, or percentage if selected)' : 'Stock (negative means unlimited)'}
      <input className="field" type="number" required min={field === 'buyPrice' ? 0 : -2147483648} max={2147483647} step={1} value={draft[field]}
        onChange={event => setDraft(value => ({ ...value, [field]: Number(event.target.value) }))} />
    </label>)}</div>
    {(['stackable', 'consumable', 'percentage'] as const).map(field => <label className="flex items-center gap-3 text-sm text-white" key={field}>
      <input type="checkbox" checked={draft[field]} onChange={event => setDraft(value => ({ ...value, [field]: event.target.checked }))} />
      {{ stackable: 'Members can own more than one', consumable: 'Consumable item', percentage: 'Price is a percentage of the buyer’s wallet' }[field]}
    </label>)}
    </fieldset>
    {save.error ? <p role="alert" className="text-rose-200">{dashboardError(save.error, "Shop Manager", true)}</p> : null}
    <FormActions dirty={dirty} saving={save.isLoading} label="Save item" onDiscard={() => { setDraft(item); save.reset(); }} />
  </form>;
}

export default function ShopManager({ guildId, roleRewards = true }: { guildId: string; roleRewards?: boolean }) {
  const [search, setSearch] = useState('');
  const [cursorStack, setCursorStack] = useState<number[]>([]);
  const [selected, setSelected] = useState<ItemDraft>(empty);
  const [editorVersion, setEditorVersion] = useState(0);
  const [saved, setSaved] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const catalog = trpc.item.catalog.useQuery({ guildId, search, cursor: cursorStack.at(-1) }, { enabled: Boolean(guildId), retry: false });
  const utils = trpc.useContext();
  return <section>
    {!roleRewards ? <p className="status-panel mt-4">Items that grant Discord roles can be edited only in the administrator dashboard.</p> : null}
    <h1 className="page-title">Shared shop</h1><p className="muted mt-2">Create and edit items, prices, stock, and role rewards.</p>
    <div className="mt-6 grid gap-6 xl:grid-cols-2">
      <div className="surface p-5">
        <label className="grid gap-2 text-sm text-white">Search items<input className="field" type="search" value={search} onChange={event => { setSearch(event.target.value); setCursorStack([]); }} /></label>
        {catalog.isLoading ? <p role="status" className="muted mt-4">Loading shop…</p> : catalog.error ? <p role="alert" className="text-rose-200 mt-4">{dashboardError(catalog.error, "Shop Manager", false)}</p> :
          <ul className="mt-4 divide-y divide-white/10">{catalog.data?.items.map(item => <li className="flex flex-wrap items-center justify-between gap-3 py-3" key={item.id}>
            <span className="text-sm text-white">#{item.id} {item.emoji} {item.name} · {item.buyPrice}{item.percentage ? '%' : ' coins'} · {item.stock < 0 ? 'Unlimited' : item.stock + ' in stock'}</span>
            <button className="button" type="button" disabled={saving || (!roleRewards && Boolean(item.roleGiven))} onClick={() => {
              if (dirty && !window.confirm('Discard unsaved changes to this item?')) return;
              setSelected({ ...item, description: item.description ?? '', emoji: item.emoji ?? '', roleGiven: item.roleGiven ?? '' }); setEditorVersion(value => value + 1); setSaved(false);
            }}>Edit</button>
          </li>)}</ul>}
        {catalog.data?.items.length === 0 ? <p className="muted mt-4">No items match this search.</p> : null}
        <div className="mt-4 flex flex-wrap gap-2">
          <button className="button" type="button" disabled={!cursorStack.length} onClick={() => setCursorStack(values => values.slice(0, -1))}>Previous</button>
          <button className="button" type="button" disabled={!catalog.data?.nextCursor} onClick={() => { if (catalog.data?.nextCursor) setCursorStack(values => [...values, catalog.data!.nextCursor!]); }}>Next</button>
          <button className="button" type="button" disabled={saving} onClick={() => {
            if (dirty && !window.confirm('Discard unsaved changes to this item?')) return;
            setSelected(empty); setEditorVersion(value => value + 1); setSaved(false);
          }}>New item</button>
        </div>
      </div>
      <div>{saved ? <p role="status" className="status-panel mb-4">Item saved.</p> : null}
        <ItemEditor key={guildId + ':' + editorVersion} guildId={guildId} item={selected} roleRewards={roleRewards} onDirtyChange={setDirty}
          onSavingChange={setSaving} onSaved={item => { setSelected(item); setEditorVersion(value => value + 1); setSaved(true); void utils.item.catalog.invalidate(); void utils.guild.getRecentActivity.invalidate({ guildId }); }} />
      </div>
    </div>
  </section>;
};
