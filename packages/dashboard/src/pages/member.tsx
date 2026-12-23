import { dashboardError } from '@bbc-bot/node/userErrors.cjs';
import Head from "next/head";
import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";
import Logo from "../components/Logo/Logo";
import AccountMenu from "../components/AccountMenu/AccountMenu";
import ScheduleManager from "../components/ScheduleManager/ScheduleManager";
import ListNavigation from "../components/ListNavigation/ListNavigation";
import MemberShop from '../components/MemberShop/MemberShop';
import { requirePageSession } from "../shared/get-server-session";
import { trpc } from "../utils/trpc";

const dates = new Intl.DateTimeFormat("en-PH", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Manila",
});

function Goals() {
  const [view, setView] = useState<"active" | "history">("active");
  const [cursors, setCursors] = useState<string[]>([]);
  const goals = trpc.community.listGoals.useQuery({ view, cursor: cursors.at(-1) }, { retry: false });
  const utils = trpc.useContext();
  const requests = useRef<Record<string, string>>({});
  const contribute = trpc.community.contribute.useMutation({
    onSuccess: (_saved, input) => {
      delete requests.current[input.id];
      void utils.community.listGoals.invalidate();
      void utils.community.goals.invalidate();
      void utils.member.overview.invalidate();
      void utils.member.history.invalidate();
    },
  });
  function submit(
    event: FormEvent<HTMLFormElement>,
    id: string,
    title: string
  ) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const amount = Number(data.get("amount"));
    if (
      !window.confirm(
        "Contribute " +
          amount +
          " coins to " +
          title +
          "? Coins go into the server bank."
      )
    )
      return;
    requests.current[id] ||= crypto.randomUUID();
    contribute.mutate({ id, amount, requestId: requests.current[id]! });
  }
  return (
    <section className="surface mt-6 p-5">
      <h2 className="text-lg font-semibold">Community goals</h2>
      <p className="muted mt-2">
        Contributions are optional and go into the server bank. Progress records
        past contributions; it is not a separate wallet.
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
      {goals.error || contribute.error ? (
        <p role="alert" className="mt-3 text-rose-200">
          {(goals.error ? dashboardError(goals.error, "member", false) : undefined) || (contribute.error ? dashboardError(contribute.error, "member", true) : undefined)}
        </p>
      ) : null}
      {contribute.isSuccess ? (
        <p role="status" className="mt-3 text-emerald-200">
          Contribution recorded.
        </p>
      ) : null}
      <ul className="mt-3 divide-y divide-white/10">
        {goals.data?.goals.map((goal) => (
          <li key={goal.id} className="py-4">
            <h3 className="font-semibold">{goal.title}</h3>
            <p className="muted">{goal.description}</p>
            <progress
              className="mt-3 w-full"
              aria-label={goal.title + " progress"}
              value={goal.contributed}
              max={goal.target}
            />
            <p className="muted">
              {goal.contributed} / {goal.target} coins ·{" "}
              {goal.achievedAt
                ? "Complete"
                : goal.enabled
                ? "Active"
                : "Paused"}
            </p>
            {goal.enabled && !goal.achievedAt ? (
              <form
                className="mt-3 flex flex-wrap items-end gap-3"
                onSubmit={(event) => submit(event, goal.id, goal.title)}
              >
                <label className="grid gap-2">
                  Coins to contribute
                  <input
                    className="field"
                    name="amount"
                    type="number"
                    min={1}
                    max={goal.target - goal.contributed}
                    step={1}
                    required
                    disabled={contribute.isLoading}
                  />
                </label>
                <button
                  className="button"
                  type="submit"
                  disabled={contribute.isLoading}
                >
                  Contribute
                </button>
              </form>
            ) : null}
          </li>
        ))}
      </ul>
      {goals.data?.goals.length === 0 ? (
        <p className="muted mt-3">No {view === "active" ? "active" : "paused or completed"} goals on this page.</p>
      ) : null}
    </section>
  );
}

export default function MemberPage() {
  const overview = trpc.member.overview.useQuery(undefined, { retry: false });
  const [historyCursors, setHistoryCursors] = useState<string[]>([]);
  const [itemCursors, setItemCursors] = useState<number[]>([]);
  const [tab, setTab] = useState<"account" | "reminders">("account");
  const history = trpc.member.history.useQuery(
    { cursor: historyCursors.at(-1) },
    { enabled: Boolean(overview.data), retry: false }
  );
  const inventory = trpc.member.inventory.useQuery(
    { cursor: itemCursors.at(-1) },
    { enabled: Boolean(overview.data), retry: false }
  );
  return (
    <div>
      <Head>
        <title>My account | Botlog</title>
      </Head>
      <header className="site-header">
        <div className="site-width flex flex-wrap items-center justify-between gap-3 py-4">
          <Logo />
          <div className="flex gap-3">
            <Link legacyBehavior href="/dashboard">
              <a className="button">Server management</a>
            </Link>
            <AccountMenu />
          </div>
        </div>
      </header>
      <main className="site-width py-8">
        <h1 className="page-title">My account</h1>
        <p className="muted mt-2">
          Your shared wallet and personal information. Times below are in
          Manila.
        </p>
        <div className="mt-5 flex gap-3">
          <button
            className="button"
            type="button"
            aria-pressed={tab === "account"}
            onClick={() => setTab("account")}
          >
            Wallet and inventory
          </button>
          <button
            className="button"
            type="button"
            aria-pressed={tab === "reminders"}
            onClick={() => setTab("reminders")}
          >
            My reminders
          </button>
        </div>
        {tab === "reminders" ? (
          <ScheduleManager />
        ) : (
          <>
            {overview.isLoading ? (
              <p className="status-panel mt-6" role="status">
                Loading your account…
              </p>
            ) : overview.error ? (
              <p className="status-panel mt-6" role="alert">
                {dashboardError(overview.error, "member", false)}
              </p>
            ) : overview.data ? (
              <>
                <section className="surface mt-6 p-5">
                  <h2 className="text-lg font-semibold">
                    Wallet:{" "}
                    {overview.data.balance === null
                      ? "Not opened yet"
                      : overview.data.balance + " coins"}
                  </h2>
                  <p className="muted mt-2">
                    Daily reward:{" "}
                    {overview.data.dailyReward <= 0
                      ? "Disabled"
                      : overview.data.claimedToday
                      ? "Claimed today"
                      : "Available below or through /daily in Discord"}{" "}
                    · Recorded streak: {overview.data.streakDays} day(s)
                  </p>
                  <p className="muted">
                    Next daily reset: {dates.format(overview.data.nextDailyAt)}
                  </p>
                  <ul className="mt-3 space-y-1">
                    {overview.data.cooldowns.map((item) => (
                      <li key={item.name}>
                        {item.name}:{" "}
                        {item.availableAt &&
                        item.availableAt.getTime() >
                          overview.data.asOf.getTime()
                          ? dates.format(item.availableAt)
                          : "Ready or not recorded"}
                      </li>
                    ))}
                  </ul>
                </section>
                <section className="surface mt-6 p-5">
                  <h2 className="text-lg font-semibold">My inventory</h2>
                  {inventory.error ? (
                    <p role="alert">{dashboardError(inventory.error, "member", false)}</p>
                  ) : null}
                  <ul className="mt-3 space-y-2">
                    {inventory.data?.items.map((item) => (
                      <li key={item.itemId}>
                        {item.item.emoji} {item.item.name} × {item.amount}
                      </li>
                    ))}
                  </ul>
                  {inventory.data?.items.length === 0 ? (
                    <p className="muted mt-3">Your inventory is empty.</p>
                  ) : null}
                  <div className="mt-3 flex gap-3">
                    <button
                      className="button"
                      type="button"
                      disabled={!itemCursors.length || inventory.isFetching}
                      onClick={() =>
                        setItemCursors((values) => values.slice(0, -1))
                      }
                    >
                      Previous
                    </button>
                    <button
                      className="button"
                      type="button"
                      disabled={
                        !inventory.data?.nextCursor || inventory.isFetching
                      }
                      onClick={() => {
                        if (inventory.data?.nextCursor)
                          setItemCursors((values) => [
                            ...values,
                            inventory.data!.nextCursor!,
                          ]);
                      }}
                    >
                      Next
                    </button>
                  </div>
                </section>
                <section className="surface mt-6 p-5">
                  <h2 className="text-lg font-semibold">My coin history</h2>
                  <p className="muted mt-2">
                    Recorded changes include purchases and rewards. Activity
                    before the history migration is unavailable.
                  </p>
                  {history.error ? (
                    <p role="alert">{dashboardError(history.error, "member", false)}</p>
                  ) : null}
                  <div className="mt-3 overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead>
                        <tr>
                          {["When", "Reason", "Change", "Balance"].map(
                            (label) => (
                              <th key={label} scope="col" className="p-2">
                                {label}
                              </th>
                            )
                          )}
                        </tr>
                      </thead>
                      <tbody>
                        {history.data?.entries.map((entry) => (
                          <tr
                            key={entry.id.toString()}
                            className="border-t border-white/10"
                          >
                            <td className="p-2">
                              {dates.format(entry.createdAt)}
                            </td>
                            <td className="p-2">
                              {entry.kind.replaceAll("_", " ")}
                            </td>
                            <td className="p-2">{entry.delta.toString()}</td>
                            <td className="p-2">{entry.balance}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {history.data?.entries.length === 0 ? (
                    <p className="muted mt-3">No recorded changes.</p>
                  ) : null}
                  <div className="mt-3 flex gap-3">
                    <button
                      className="button"
                      type="button"
                      disabled={!historyCursors.length || history.isFetching}
                      onClick={() =>
                        setHistoryCursors((values) => values.slice(0, -1))
                      }
                    >
                      Newer
                    </button>
                    <button
                      className="button"
                      type="button"
                      disabled={!history.data?.nextCursor || history.isFetching}
                      onClick={() => {
                        if (history.data?.nextCursor)
                          setHistoryCursors((values) => [
                            ...values,
                            history.data!.nextCursor!,
                          ]);
                      }}
                    >
                      Older
                    </button>
                  </div>
                </section>
                <MemberShop />
                <Goals />
              </>
            ) : null}
          </>
        )}
      </main>
    </div>
  );
}
export const getServerSideProps = requirePageSession;
