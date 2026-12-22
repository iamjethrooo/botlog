import { dashboardError } from '@bbc-bot/node/userErrors.cjs';
import { useRef, useState, type FormEvent } from "react";
import { trpc } from "../../utils/trpc";
import type { EconomyPolicy } from "@prisma/client";
import ListNavigation from "../ListNavigation/ListNavigation";
import FormActions from '../FormActions/FormActions';
import { useUnsavedChanges } from '../UnsavedChanges/UnsavedChanges';

function PolicyForm({ policy }: { policy: EconomyPolicy }) {
  const [draft, setDraft] = useState(policy);
  const [baseline, setBaseline] = useState(policy);
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);
  useUnsavedChanges(dirty);
  const save = trpc.community.savePolicy.useMutation({ onSuccess: () => setBaseline(draft) });
  return (
    <form
      className="surface p-5"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate(draft);
      }}
    >
      <h2 className="text-lg font-semibold">Streak bonuses and reward limit</h2>
      <p className="muted mt-2">
        Each consecutive Manila-day claim adds a bonus. Missing a day starts a
        new streak. Rewards never exceed the per-person daily cap.
      </p>
      <fieldset disabled={save.isLoading} className="mt-4 grid gap-4">
        <label className="flex gap-3">
          <input
            type="checkbox"
            checked={draft.streakEnabled}
            onChange={(event) =>
              setDraft({ ...draft, streakEnabled: event.target.checked })
            }
          />
          Enable streak bonuses
        </label>
        {(["streakBonus", "streakLimit", "dailyRewardCap"] as const).map(
          (field) => (
            <label className="grid gap-2" key={field}>
              {
                {
                  streakBonus: "Bonus coins for each extra consecutive day",
                  streakLimit: "Maximum extra days counted",
                  dailyRewardCap: "Maximum coins per daily claim",
                }[field]
              }
              <input
                className="field"
                type="number"
                required
                step={1}
                min={field === "streakBonus" ? 0 : 1}
                max={field === "streakLimit" ? 365 : 2147483647}
                value={draft[field]}
                onChange={(event) =>
                  setDraft({ ...draft, [field]: Number(event.target.value) })
                }
              />
            </label>
          )
        )}
        <FormActions dirty={dirty} saving={save.isLoading} saved={save.isSuccess} label="Save reward rules" onDiscard={() => { setDraft(baseline); save.reset(); }} />
      </fieldset>
      {save.error ? (
        <p className="mt-3 text-rose-200" role="alert">
          {dashboardError(save.error, "Community Tools", true)}
        </p>
      ) : null}
    </form>
  );
}

export default function CommunityTools({ guildId }: { guildId: string }) {
  const [view, setView] = useState<"active" | "history">("active");
  const [cursors, setCursors] = useState<string[]>([]);
  const policy = trpc.community.policy.useQuery({ guildId }, { retry: false });
  const goals = trpc.community.listGoals.useQuery(
    { guildId, view, cursor: cursors.at(-1) },
    { retry: false }
  );
  const utils = trpc.useContext();
  const refresh = () => {
    void utils.community.listGoals.invalidate();
    void utils.community.managedGoals.invalidate();
    void utils.community.goals.invalidate();
    void utils.guild.getRecentActivity.invalidate();
  };
  const create = trpc.community.createGoal.useMutation({ onSuccess: refresh });
  const toggle = trpc.community.setGoalEnabled.useMutation({
    onSuccess: refresh,
  });
  const requestId = useRef("");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    requestId.current ||= crypto.randomUUID();
    create.mutate({
      guildId,
      requestId: requestId.current,
      title: String(data.get("title")),
      description: String(data.get("description")),
      target: Number(data.get("target")),
    });
  }
  return (
    <div className="mt-6 grid gap-6">
      {policy.error ? (
        <p role="alert">{dashboardError(policy.error, "Community Tools", false)}</p>
      ) : policy.data ? (
        <PolicyForm key={guildId} policy={policy.data} />
      ) : (
        <p role="status">Loading reward rules…</p>
      )}
      <section className="surface p-5">
        <h2 className="text-lg font-semibold">Community goals</h2>
        <p className="muted mt-2">
          Members choose whether to contribute coins. Contributions go into the
          server bank. Goals track historical contributions and do not create or
          award extra coins.
        </p>
        <ListNavigation
          label="Community goal pages"
          view={view}
          onViewChange={(next) => {
            setView(next);
            setCursors([]);
          }}
          page={cursors.length + 1}
          hasNext={Boolean(goals.data?.nextCursor)}
          pending={goals.isFetching}
          onPrevious={() => setCursors((values) => values.slice(0, -1))}
          onNext={() => {
            const nextCursor = goals.data?.nextCursor;
            if (nextCursor) setCursors((values) => [...values, nextCursor]);
          }}
        />
        {goals.error || toggle.error ? (
          <p role="alert" className="mt-3 text-rose-200">
            {(goals.error ? dashboardError(goals.error, "Community Tools", false) : undefined) || (toggle.error ? dashboardError(toggle.error, "Community Tools", true) : undefined)}
          </p>
        ) : null}
        <ul className="mt-4 divide-y divide-white/10">
          {goals.data?.goals.map((goal) => (
            <li className="py-3" key={goal.id}>
              <h3 className="font-semibold">{goal.title}</h3>
              <p className="muted">
                {goal.contributed} / {goal.target} coins ·{" "}
                {goal.achievedAt
                  ? "Complete"
                  : goal.enabled
                  ? "Active"
                  : "Paused"}
              </p>
              <button
                className="button mt-2"
                type="button"
                disabled={toggle.isLoading || Boolean(goal.achievedAt)}
                onClick={() =>
                  toggle.mutate({
                    guildId,
                    id: goal.id,
                    enabled: !goal.enabled,
                  })
                }
              >
                {goal.enabled ? "Pause" : "Resume"}
              </button>
            </li>
          ))}
        </ul>
        {goals.data?.goals.length === 0 ? <p className="muted mt-3">No {view === "active" ? "active" : "paused or completed"} goals on this page.</p> : null}
        <form className="mt-5 border-t border-white/10 pt-4" onSubmit={submit}>
          <h3 className="font-semibold">Create a goal</h3>
          <fieldset
            disabled={create.isLoading || create.isSuccess}
            className="mt-3 grid gap-3"
          >
            <label className="grid gap-2">
              Title
              <input name="title" className="field" required maxLength={100} />
            </label>
            <label className="grid gap-2">
              Description
              <textarea name="description" className="field" maxLength={1000} />
            </label>
            <label className="grid gap-2">
              Target coins
              <input
                name="target"
                className="field"
                type="number"
                min={1}
                max={2147483647}
                step={1}
                required
              />
            </label>
            <button
              type="submit"
              className="button button-primary justify-self-start"
            >
              {create.isLoading ? "Creating…" : "Create goal"}
            </button>
          </fieldset>
          {create.isSuccess ? (
            <div className="mt-3">
              <p role="status">Goal created.</p>
              <button
                className="button mt-2"
                type="button"
                onClick={() => {
                  create.reset();
                  requestId.current = "";
                }}
              >
                Prepare another goal
              </button>
            </div>
          ) : null}
          {create.error ? (
            <p role="alert" className="mt-3 text-rose-200">
              {dashboardError(create.error, "Community Tools", true)}
            </p>
          ) : null}
        </form>
      </section>
    </div>
  );
}
