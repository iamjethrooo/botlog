import { dashboardError } from '@bbc-bot/node/userErrors.cjs';
import { useState, type FormEvent } from 'react';
import type { ServerRules } from '@prisma/client';
import { trpc } from '../../utils/trpc';
import ResourcePicker from '../ResourcePicker/ResourcePicker';
import FormActions from '../FormActions/FormActions';
import { useUnsavedChanges } from '../UnsavedChanges/UnsavedChanges';

const capabilityLabels = { ANNOUNCEMENTS: 'Announcements', GIVEAWAYS: 'Giveaways', SHOP: 'Shop', EVENTS: 'Events' };
type Capability = keyof typeof capabilityLabels;
function isCapability(value: string): value is Capability {
  return Object.prototype.hasOwnProperty.call(capabilityLabels, value);
}

function RulesEditor({ initial }: { initial: ServerRules }) {
  const [draft, setDraft] = useState(initial);
  const [baseline, setBaseline] = useState(initial);
  const channels = trpc.staff.channels.useQuery({ guildId: initial.guildId }, { retry: false });
  const utils = trpc.useContext();
  const save = trpc.rules.save.useMutation({ onSuccess: saved => {
    setDraft(saved);
    setBaseline(saved);
    void utils.rules.get.invalidate({ guildId: initial.guildId });
    void utils.guild.getRecentActivity.invalidate({ guildId: initial.guildId });
  } });
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);
  useUnsavedChanges(dirty);
  const fields = { commandChannelIds: 'Allowed command channels', rewardExcludedChannelIds: 'Channels excluded from chat rewards', mediaOnlyChannelIds: 'Media-only channels' } as const;
  const options = channels.data?.channels.map(channel => ({ id: channel.id, name: `#${channel.name}` })) ?? [];

  return <form className="surface mt-6 p-5" onSubmit={event => { event.preventDefault(); save.mutate(draft); }}>
    <h2 className="text-lg font-semibold">Channel rules</h2>
    <p className="muted mt-2">Changes take effect within 30 seconds. Search channels and select each one you need.</p>
    <fieldset className="mt-4 grid gap-4 lg:grid-cols-2" disabled={save.isLoading || !channels.data}>
      <label className="flex items-center gap-3 lg:col-span-2"><input type="checkbox" checked={draft.restrictCommands} onChange={event => setDraft({ ...draft, restrictCommands: event.target.checked })} />Restrict commands to selected channels</label>
      {(Object.keys(fields) as (keyof typeof fields)[]).map(field => <ResourcePicker key={field} label={fields[field]} multiple
        options={options} value={draft[field]} onChange={values => { save.reset(); setDraft({ ...draft, [field]: values }); }} />)}
      <ResourcePicker label="Media discussion destination" options={options} value={draft.mediaDiscussionChannelId ?? ''}
        onChange={value => { save.reset(); setDraft({ ...draft, mediaDiscussionChannelId: value || null }); }} />
      <div className="lg:col-span-2"><FormActions dirty={dirty} saving={save.isLoading} saved={save.isSuccess} label="Save channel rules"
        onDiscard={() => { setDraft(baseline); save.reset(); }} /></div>
    </fieldset>
    {channels.isLoading ? <p role="status" className="muted mt-3">Loading channels…</p> : null}
    {save.error || channels.error ? <p role="alert" className="mt-3 text-rose-200">{(save.error ? dashboardError(save.error, "Server Configuration", true) : undefined) || (channels.error ? dashboardError(channels.error, "Server Configuration", false) : undefined)}</p> : null}
  </form>;
}

export default function ServerConfiguration({ guildId }: { guildId: string }) {
  const rules = trpc.rules.get.useQuery({ guildId }, { retry: false });
  const grants = trpc.staff.grants.useQuery({ guildId }, { retry: false });
  const roles = trpc.guild.getRoles.useQuery({ guildId }, { retry: false });
  const empty = { roleId: '', capabilities: [] as Capability[] };
  const [draft, setDraft] = useState(empty);
  const [baseline, setBaseline] = useState(empty);
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);
  const confirmDiscard = useUnsavedChanges(dirty);
  const utils = trpc.useContext();
  const save = trpc.staff.save.useMutation({ onSuccess: () => {
    setBaseline(draft);
    void utils.staff.grants.invalidate();
    void utils.staff.available.invalidate();
    void utils.guild.getRecentActivity.invalidate({ guildId });
  } });
  const options = roles.data?.roles.filter(role => role.id !== guildId && !role.managed).map(role => ({ id: role.id, name: `@${role.name}` })) ?? [];
  const roleName = (id: string) => options.find(role => role.id === id)?.name ?? `Unavailable role (${id})`;
  function selectRole(roleId: string) {
    if (!confirmDiscard()) return;
    const next = { roleId, capabilities: grants.data?.filter(grant => grant.roleId === roleId).map(grant => grant.capability).filter(isCapability) ?? [] };
    setDraft(next);
    setBaseline(next);
    save.reset();
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    const access = draft.capabilities.map(capability => capabilityLabels[capability]).join(', ') || 'no delegated tools (revoke access)';
    if (window.confirm(`Give ${roleName(draft.roleId)} access to ${access}?`)) save.mutate({ guildId, ...draft });
  }

  return <>
    {rules.error ? <p role="alert">{dashboardError(rules.error, "Server Configuration", false)}</p> : rules.data ? <RulesEditor key={guildId} initial={rules.data} /> : <p role="status">Loading channel rules…</p>}
    <form className="surface mt-6 p-5" onSubmit={submit}>
      <h2 className="text-lg font-semibold">Staff access</h2>
      <p className="muted mt-2">Choose a role and the tools it can use. Coin corrections, economy settings, quests, and access grants remain administrator-only. Clear all tools to revoke access.</p>
      <ul className="mt-4 divide-y divide-white/10">{Array.from(new Set(grants.data?.map(grant => grant.roleId))).map(roleId => <li className="flex flex-wrap items-center justify-between gap-3 py-3" key={roleId}>
        <div><p className="text-sm font-semibold">{roleName(roleId)}</p><p className="muted">{grants.data?.filter(grant => grant.roleId === roleId).map(grant => isCapability(grant.capability) ? capabilityLabels[grant.capability] : grant.capability).join(', ')}</p></div>
        <button className="button" type="button" disabled={save.isLoading || !roles.data || !grants.data} onClick={() => selectRole(roleId)}>Edit access</button>
      </li>)}</ul>
      {grants.data?.length === 0 ? <p className="muted mt-3">No roles have delegated access yet.</p> : null}
      <fieldset className="mt-4 grid gap-3" disabled={save.isLoading || !roles.data || !grants.data}>
        <ResourcePicker label="Staff role" options={options} value={draft.roleId} required onChange={selectRole} />
        {(Object.keys(capabilityLabels) as Capability[]).map(capability => <label className="flex min-h-[40px] items-center gap-3" key={capability}>
          <input type="checkbox" checked={draft.capabilities.includes(capability)} onChange={event => {
            save.reset();
            setDraft({ ...draft, capabilities: event.target.checked ? [...draft.capabilities, capability] : draft.capabilities.filter(value => value !== capability) });
          }} />{capabilityLabels[capability]}
        </label>)}
        <FormActions dirty={dirty} saving={save.isLoading} saved={save.isSuccess} label="Save access"
          disabled={!draft.roleId || (draft.capabilities.length > 0 && !options.some(role => role.id === draft.roleId))}
          onDiscard={() => { setDraft(baseline); save.reset(); }} />
      </fieldset>
      {roles.isLoading || grants.isLoading ? <p role="status" className="muted mt-3">Loading roles and staff access…</p> : null}
      {save.error || grants.error || roles.error ? <p role="alert" className="mt-3 text-rose-200">{(save.error ? dashboardError(save.error, "Server Configuration", true) : undefined) || (grants.error ? dashboardError(grants.error, "Server Configuration", false) : undefined) || (roles.error ? dashboardError(roles.error, "Server Configuration", false) : undefined)}</p> : null}
    </form>
  </>;
}
