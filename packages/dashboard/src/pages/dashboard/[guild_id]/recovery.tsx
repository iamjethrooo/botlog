import { dashboardError } from '@bbc-bot/node/userErrors.cjs';
import { useRouter } from "next/router";
import { useRef, useState, type FormEvent, type ReactElement } from "react";
import DashboardLayout from "../../../components/DashboardLayout";
import { trpc } from "../../../utils/trpc";
import { requirePageSession } from "../../../shared/get-server-session";
import type { NextPageWithLayout } from "../../_app";
import ReviewDialog from '../../../components/ReviewDialog/ReviewDialog';

function RecoveryTools({ guildId }: { guildId: string }) {
  const [cursors, setCursors] = useState<string[]>([]);
  const [includeClosed, setIncludeClosed] = useState(false);
  const [userId, setUserId] = useState("");
  const [notice, setNotice] = useState("");
  const [reviewed, setReviewed] = useState<{ id: string; kind: string; status: string; userDiscordId: string }>();
  const requestId = useRef("");
  const utils = trpc.useContext();
  const list = trpc.recovery.list.useQuery(
    { guildId, cursor: cursors.at(-1), includeClosed },
    { retry: false, refetchInterval: 30000 }
  );
  const balance = trpc.recovery.currentBalance.useQuery(
    { guildId, userId },
    { enabled: /^\d{17,20}$/.test(userId), retry: false }
  );
  const refresh = () => {
    void utils.recovery.list.invalidate();
    void utils.guild.getRecentActivity.invalidate();
  };
  const retry = trpc.recovery.retry.useMutation({
    onSuccess: () => {
      setNotice(
        "Safe role retry queued. Review its status after the bot processes it."
      );
      refresh();
    },
  });
  const resolve = trpc.recovery.resolve.useMutation({
    onSuccess: () => {
      setNotice("Action marked reviewed. No coins were changed.");
      setReviewed(undefined);
      refresh();
    },
  });
  const correct = trpc.recovery.correctBalance.useMutation({
    onSuccess: (result) => {
      requestId.current = "";
      setNotice("Correction recorded. New balance: " + result.balance);
      void balance.refetch();
      void utils.economyReport.history.invalidate();
      refresh();
    },
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!balance.data) return;
    const data = new FormData(event.currentTarget);
    const amount = Number(data.get("amount"));
    const reason = String(data.get("reason"));
    if (
      !window.confirm(
        "Change " +
          userId +
          " by " +
          amount +
          " coins? Current balance: " +
          balance.data.cash +
          ". Confirm you checked the original payment and delivery."
      )
    )
      return;
    requestId.current ||= crypto.randomUUID();
    correct.mutate({
      guildId,
      userId,
      amount,
      expectedBalance: balance.data.cash,
      reason,
      requestId: requestId.current,
    });
  }
  return (
    <div className="mt-6 grid gap-6">
      {notice ? (
        <p className="status-panel" role="status">
          {notice}
        </p>
      ) : null}
      {retry.error || resolve.error ? (
        <p role="alert" className="status-panel">
          {(retry.error ? dashboardError(retry.error, "recovery", true) : undefined) || (resolve.error ? dashboardError(resolve.error, "recovery", true) : undefined)}
        </p>
      ) : null}
      <section className="surface p-5">
        <h2 className="text-lg font-semibold">Delivery review</h2>
        <p className="muted mt-2">
          Role retries do not charge again. Messages with uncertain delivery
          need a channel check; they cannot be automatically resent or refunded
          here. Only actions recorded by this version appear.
        </p>
        <label className="mt-4 flex gap-3">
          <input
            type="checkbox"
            checked={includeClosed}
            onChange={(event) => {
              setIncludeClosed(event.target.checked);
              setCursors([]);
            }}
          />
          Include completed and reviewed actions
        </label>
        {list.error ? (
          <p role="alert" className="mt-3 text-rose-200">
            {dashboardError(list.error, "recovery", false)}
          </p>
        ) : list.isLoading ? (
          <p role="status" className="muted mt-3">
            Loading actions…
          </p>
        ) : null}
        <ul className="mt-3 divide-y divide-white/10">
          {list.data?.actions.map((action) => (
            <li className="py-4" key={action.id}>
              <h3 className="font-semibold">
                {action.kind.replaceAll("_", " ")} · {action.status}
              </h3>
              <p className="muted break-all">
                Member {action.userDiscordId} · {action.amount} coins ·{" "}
                {action.id}
              </p>
              {action.note ? <p className="muted mt-1">{action.note}</p> : null}
              <div className="mt-3 flex flex-wrap gap-3">
                {action.channelId ? (
                  <a
                    className="button"
                    href={
                      "https://discord.com/channels/" +
                      guildId +
                      "/" +
                      action.channelId +
                      "/" +
                      (action.messageId ?? "")
                    }
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open destination
                  </a>
                ) : null}
                {action.sourceMessageId && action.sourceChannelId ? (
                  <a
                    className="button"
                    href={
                      "https://discord.com/channels/" +
                      guildId +
                      "/" +
                      action.sourceChannelId +
                      "/" +
                      action.sourceMessageId
                    }
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open original message
                  </a>
                ) : null}
                {["ROLE_DELIVERY", "BAIL_ROLE"].includes(action.kind) &&
                ["FAILED", "UNCERTAIN"].includes(action.status) ? (
                  <button
                    className="button"
                    type="button"
                    disabled={retry.isLoading}
                    onClick={() => retry.mutate({ guildId, id: action.id })}
                  >
                    Retry role action safely
                  </button>
                ) : null}
                {["FAILED", "UNCERTAIN"].includes(action.status) ? (
                  <button
                    className="button"
                    type="button"
                    disabled={resolve.isLoading}
                    onClick={() => {
                      resolve.reset();
                      setReviewed(action);
                    }}
                  >
                    Mark reviewed
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
        {list.data?.actions.length === 0 ? (
          <p className="muted mt-4">No matching actions need review.</p>
        ) : null}
        <div className="mt-4 flex gap-3">
          <button
            className="button"
            type="button"
            disabled={!cursors.length || list.isFetching}
            onClick={() => setCursors((values) => values.slice(0, -1))}
          >
            Previous
          </button>
          <button
            className="button"
            type="button"
            disabled={!list.data?.nextCursor || list.isFetching}
            onClick={() => {
              if (list.data?.nextCursor)
                setCursors((values) => [...values, list.data!.nextCursor!]);
            }}
          >
            Next
          </button>
        </div>
      </section>
      {reviewed ? <ReviewDialog title="Resolve a recovery action" action="Mark reviewed" pending={resolve.isLoading}
        error={(resolve.error ? dashboardError(resolve.error, "recovery", true) : undefined)} onClose={() => setReviewed(undefined)} onSubmit={note => resolve.mutate({ guildId, id: reviewed.id, note })}>
        <p className="font-semibold text-slate-100">{reviewed.kind.replaceAll('_', ' ')} · {reviewed.status}</p>
        <p className="break-all">Member: {reviewed.userDiscordId} · Record: {reviewed.id}</p>
        <p>Confirm you checked the original payment and delivery. Resolving this action stops its automatic reconciliation.</p>
        <p>No messages will be resent, roles changed, or coins moved.</p>
      </ReviewDialog> : null}
      <form className="surface p-5" onSubmit={submit}>
        <h2 className="text-lg font-semibold">Logged wallet correction</h2>
        <p className="muted mt-2">
          Use after reviewing coin history and Discord. Enter a signed amount:
          positive adds coins, negative removes them. Every correction records
          your account and reason.
        </p>
        <fieldset className="mt-4 grid gap-4" disabled={correct.isLoading}>
          <label className="grid gap-2">
            Member Discord ID
            <input
              className="field"
              value={userId}
              pattern="[0-9]{17,20}"
              required
              onChange={(event) => setUserId(event.target.value)}
            />
          </label>
          {balance.data ? (
            <p className="muted">Current balance: {balance.data.cash} coins</p>
          ) : /^\d{17,20}$/.test(userId) && !balance.isFetching ? (
            <p className="muted">
              {(balance.error ? dashboardError(balance.error, "recovery", false) : undefined) || "Wallet not found."}
            </p>
          ) : null}
          <label className="grid gap-2">
            Coin adjustment
            <input
              className="field"
              name="amount"
              type="number"
              step={1}
              min={-2147483648}
              max={2147483647}
              required
            />
          </label>
          <label className="grid gap-2">
            Reason and original payment reference
            <textarea
              className="field"
              name="reason"
              required
              minLength={5}
              maxLength={500}
            />
          </label>
          <button
            className="button button-primary justify-self-start"
            type="submit"
            disabled={!balance.data || balance.isFetching}
          >
            {correct.isLoading ? "Saving…" : "Review and apply correction"}
          </button>
        </fieldset>
        {correct.error ? (
          <p role="alert" className="mt-3 text-rose-200">
            {dashboardError(correct.error, "recovery", true)} Retry the same details after an uncertain
            response.
          </p>
        ) : null}
        {correct.isError ? (
          <button
            className="button mt-3"
            type="button"
            onClick={() => {
              if (
                window.confirm(
                  "Check coin history first. Start a new correction request only after confirming the previous outcome."
                )
              ) {
                requestId.current = "";
                correct.reset();
                void balance.refetch();
              }
            }}
          >
            Start a new correction draft
          </button>
        ) : null}
      </form>
    </div>
  );
}
const RecoveryPage: NextPageWithLayout = () => {
  const { query } = useRouter();
  const guildId = typeof query.guild_id === "string" ? query.guild_id : "";
  return (
    <section>
      <h1 className="page-title">Coin recovery</h1>
      {guildId ? <RecoveryTools key={guildId} guildId={guildId} /> : null}
    </section>
  );
};
RecoveryPage.getLayout = (page: ReactElement) => (
  <DashboardLayout>{page}</DashboardLayout>
);
export const getServerSideProps = requirePageSession;
export default RecoveryPage;
