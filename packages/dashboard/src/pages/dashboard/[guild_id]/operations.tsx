import { dashboardError } from '@bbc-bot/node/userErrors.cjs';
import { useRouter } from "next/router";
import { useState, type FormEvent, type ReactElement } from "react";
import type { OperatorSettings } from "@prisma/client";
import DashboardLayout from "../../../components/DashboardLayout";
import RuntimeHealth from "../../../components/RuntimeHealth/RuntimeHealth";
import { WorkerStatus, AttentionInbox } from '../../../components/OperationsTools/OperationsTools';
import { trpc } from "../../../utils/trpc";
import { requirePageSession } from "../../../shared/get-server-session";
import type { NextPageWithLayout } from "../../_app";
import FormActions from '../../../components/FormActions/FormActions';
import { useUnsavedChanges } from '../../../components/UnsavedChanges/UnsavedChanges';
import ResourcePicker from '../../../components/ResourcePicker/ResourcePicker';

function AlertSettings({ settings }: { settings: OperatorSettings }) {
  const [draft, setDraft] = useState(settings);
  const [baseline, setBaseline] = useState(settings);
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);
  useUnsavedChanges(dirty);
  const channels = trpc.channel.getAll.useQuery(
    { guildId: settings.guildId },
    { retry: false }
  );
  const save = trpc.operations.saveSettings.useMutation({ onSuccess: () => setBaseline(draft) });
  function submit(event: FormEvent) {
    event.preventDefault();
    save.mutate(draft);
  }
  return (
    <form className="surface mt-6 p-5" onSubmit={submit}>
      <h2 className="text-lg font-semibold">Operator alerts</h2>
      <p className="muted mt-2">
        One notice after a service stays unavailable for 90 seconds, followed by
        one recovery notice. Alerts are sent by the bot; a Discord outage can
        delay them.
      </p>
      <fieldset className="mt-4 grid gap-4" disabled={save.isLoading}>
        <label className="flex gap-3">
          <input
            type="checkbox"
            checked={draft.alertsEnabled}
            onChange={(event) =>
              setDraft({ ...draft, alertsEnabled: event.target.checked })
            }
          />
          Enable service alerts
        </label>
        <ResourcePicker label="Operator channel" value={draft.alertChannelId ?? ''} required={draft.alertsEnabled}
          options={channels.data?.channels.map(channel => ({ id: channel.id, name: `#${channel.name}` })) ?? []}
          disabled={!channels.data} onChange={value => setDraft({ ...draft, alertChannelId: value || null })} />
        <FormActions dirty={dirty} saving={save.isLoading} saved={save.isSuccess} label="Save alert settings" onDiscard={() => { setDraft(baseline); save.reset(); }} />
      </fieldset>
      {save.error || channels.error ? (
        <p role="alert" className="mt-3 text-rose-200">
          {(save.error ? dashboardError(save.error, "operations", true) : undefined) || (channels.error ? dashboardError(channels.error, "operations", false) : undefined)}
        </p>
      ) : null}
    </form>
  );
}
const OperationsPage: NextPageWithLayout = () => {
  const { query } = useRouter();
  const guildId = typeof query.guild_id === "string" ? query.guild_id : "";
  const source = query.source === 'giveaways' || query.source === 'roles' || query.source === 'colors' ? query.source : 'schedules';
  const settings = trpc.operations.settings.useQuery(
    { guildId },
    { enabled: Boolean(guildId), retry: false }
  );
  return (
    <section>
      <h1 className="page-title">Service monitoring</h1>
      {guildId ? <RuntimeHealth guildId={guildId} /> : null}
      {guildId ? <><WorkerStatus guildId={guildId} /><AttentionInbox key={guildId + ':' + source} guildId={guildId} initialSource={source} /></> : null}
      {settings.error ? (
        <p role="alert" className="status-panel mt-6">
          {dashboardError(settings.error, "operations", false)}
        </p>
      ) : settings.data ? (
        <AlertSettings key={guildId} settings={settings.data} />
      ) : null}
      <section className="surface mt-6 p-5">
        <h2 className="text-lg font-semibold">Optional playback test</h2>
        <p className="muted mt-2">
          In Discord, join a test voice channel and run{" "}
          <code>/music-test url:</code> with an HTTPS audio file no longer than
          10 seconds. Everyone in that channel may hear it. This admin-only test
          refuses to run while the player or queue is in use.
        </p>
        <p className="muted mt-2">
          The result reports whether the audio server saw playback start and
          finish. A person in the channel must confirm it was audible.
        </p>
      </section>
    </section>
  );
};
OperationsPage.getLayout = (page: ReactElement) => (
  <DashboardLayout>{page}</DashboardLayout>
);
export const getServerSideProps = requirePageSession;
export default OperationsPage;
