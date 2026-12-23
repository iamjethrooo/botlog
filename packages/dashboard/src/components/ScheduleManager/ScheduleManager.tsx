import { dashboardError } from '@bbc-bot/node/userErrors.cjs';
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ScheduledPost } from "@prisma/client";
import {
  formatScheduleInput,
  zonedScheduleTime,
} from "@bbc-bot/api/src/scheduleTime";
import { trpc } from "../../utils/trpc";
import ListNavigation from "../ListNavigation/ListNavigation";
import FormActions from '../FormActions/FormActions';
import { useUnsavedChanges } from '../UnsavedChanges/UnsavedChanges';

type Draft = {
  id?: string;
  title: string;
  content: string;
  timeZone: string;
  localTime: string;
  repeatMinutes: number;
  channelId: string;
  enabled: boolean;
};
const empty: Draft = {
  title: "",
  content: "",
  timeZone: "Asia/Manila",
  localTime: "",
  repeatMinutes: 0,
  channelId: "",
  enabled: true,
};

function Editor({
  guildId,
  post,
  onSaved,
  onDirtyChange,
  onSavingChange,
}: {
  guildId?: string;
  post?: ScheduledPost;
  onSaved: (post: ScheduledPost) => void;
  onDirtyChange: (dirty: boolean) => void;
  onSavingChange: (pending: boolean) => void;
}) {
  const [draft, setDraft] = useState<Draft>(
    post
      ? {
          ...post,
          localTime: formatScheduleInput(post.nextAt, post.timeZone),
          repeatMinutes: post.repeatMinutes ?? 0,
          channelId: post.channelId ?? "",
        }
      : empty
  );
  const [baseline] = useState(draft);
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);
  useUnsavedChanges(dirty);
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);
  const requestId = useRef("");
  const [error, setError] = useState("");
  const reminder = trpc.schedule.saveReminder.useMutation({
    onSuccess: onSaved,
  });
  const announcement = trpc.schedule.saveAnnouncement.useMutation({
    onSuccess: onSaved,
  });
  const channels = trpc.staff.channels.useQuery(
    { guildId: guildId ?? "" },
    { enabled: Boolean(guildId), retry: false }
  );
  const pending = reminder.isLoading || announcement.isLoading;
  useEffect(() => { onSavingChange(pending); }, [pending, onSavingChange]);
  function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    try {
      const nextAt = zonedScheduleTime(draft.localTime, draft.timeZone);
      if (nextAt.getTime() <= Date.now())
        throw new Error("Choose a future date and time.");
      if (!requestId.current) requestId.current = crypto.randomUUID();
      const data = {
        id: draft.id,
        requestId: requestId.current,
        title: draft.title,
        content: draft.content,
        nextAt,
        timeZone: draft.timeZone,
        repeatMinutes: draft.repeatMinutes || null,
        enabled: draft.enabled,
      };
      if (guildId)
        announcement.mutate({ ...data, guildId, channelId: draft.channelId });
      else reminder.mutate(data);
    } catch (error) {
      setError(
        error instanceof Error ? dashboardError(error, "Schedule Manager", false) : "Check the date and time zone."
      );
    }
  }
  return (
    <form id="schedule-editor" onSubmit={submit} className="surface scroll-mt-5 p-5">
      <h2 className="text-lg font-semibold">
        {post
          ? "Edit schedule"
          : guildId
          ? "New announcement"
          : "New personal reminder"}
      </h2>
      <p className="muted mt-2">
        {guildId
          ? "Posts in the chosen server channel."
          : "Delivered as a Discord DM. Allow direct messages from this bot."}{" "}
        Mentions will not ping.
      </p>
      <fieldset disabled={pending} className="mt-4 grid gap-4">
        <label className="grid gap-2">
          Title
          <input
            className="field"
            value={draft.title}
            required
            maxLength={100}
            onChange={(event) =>
              setDraft({ ...draft, title: event.target.value })
            }
          />
        </label>
        <label className="grid gap-2">
          Message
          <textarea
            className="field"
            value={draft.content}
            maxLength={1800}
            onChange={(event) =>
              setDraft({ ...draft, content: event.target.value })
            }
          />
        </label>
        {guildId ? (
          <label className="grid gap-2">
            Channel
            <select
              className="field"
              value={draft.channelId}
              required
              onChange={(event) =>
                setDraft({ ...draft, channelId: event.target.value })
              }
            >
              <option value="">Choose a text channel</option>
              {channels.data?.channels.map((channel) => (
                <option key={channel.id} value={channel.id}>
                  #{channel.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {channels.error ? <p role="alert">{dashboardError(channels.error, "Schedule Manager", false)}</p> : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="grid gap-2">
            Date and time
            <input
              className="field"
              type="datetime-local"
              required
              value={draft.localTime}
              onChange={(event) =>
                setDraft({ ...draft, localTime: event.target.value })
              }
            />
          </label>
          <label className="grid gap-2">
            Time zone
            <input
              className="field"
              list="schedule-zones"
              required
              value={draft.timeZone}
              onChange={(event) =>
                setDraft({ ...draft, timeZone: event.target.value })
              }
            />
            <datalist id="schedule-zones">
              {[
                "Asia/Manila",
                "UTC",
                "America/New_York",
                "Europe/London",
                "Asia/Tokyo",
              ].map((zone) => (
                <option key={zone} value={zone} />
              ))}
            </datalist>
          </label>
        </div>
        <label className="grid gap-2">
          Repeat
          <select
            className="field"
            value={draft.repeatMinutes}
            onChange={(event) =>
              setDraft({ ...draft, repeatMinutes: Number(event.target.value) })
            }
          >
            <option value={0}>Once</option>
            <option value={60}>Every hour</option>
            <option value={1440}>Every 24 hours</option>
            <option value={10080}>Every 7 days</option>
            {![0, 60, 1440, 10080].includes(draft.repeatMinutes) ? (
              <option value={draft.repeatMinutes}>
                Every {draft.repeatMinutes} minutes
              </option>
            ) : null}
          </select>
        </label>
        <label className="flex gap-3">
          <input
            type="checkbox"
            checked={draft.enabled}
            onChange={(event) =>
              setDraft({ ...draft, enabled: event.target.checked })
            }
          />
          Enabled
        </label>
        <p className="muted">
          Repeats use elapsed time, so the local hour can change when daylight
          saving changes. After downtime, one overdue delivery is sent and
          missed repeats are skipped.
        </p>
        <FormActions dirty={dirty} saving={pending} label="Save schedule" onDiscard={() => {
          setDraft(baseline); setError(''); reminder.reset(); announcement.reset();
        }} />
      </fieldset>
      {error || reminder.error || announcement.error ? (
        <p role="alert" className="mt-3 text-rose-200">
          {error || (reminder.error ? dashboardError(reminder.error, "Schedule Manager", true) : undefined) || (announcement.error ? dashboardError(announcement.error, "Schedule Manager", true) : undefined)}
        </p>
      ) : null}
    </form>
  );
}

export default function ScheduleManager({ guildId }: { guildId?: string }) {
  const [view, setView] = useState<"active" | "history">("active");
  const [cursors, setCursors] = useState<string[]>([]);
  const report = trpc.schedule.list.useQuery(
    { guildId, view, cursor: cursors.at(-1) },
    { retry: false }
  );
  const [selected, setSelected] = useState<ScheduledPost>();
  const [version, setVersion] = useState(0);
  const [notice, setNotice] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const utils = trpc.useContext();
  const refresh = () => {
    void utils.schedule.list.invalidate();
    void utils.schedule.mine.invalidate();
    void utils.schedule.announcements.invalidate();
    void utils.guild.getRecentActivity.invalidate();
  };
  const cancel = trpc.schedule.cancel.useMutation({
    onSuccess: (result, input) => {
      if (selected?.id === input.id) {
        setSelected({ ...selected, enabled: false });
        setVersion((value) => value + 1);
      }
      setNotice(result.note);
      refresh();
    },
  });
  return (
    <div className="mt-6 grid gap-6 xl:grid-cols-2">
      <section className="surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">
            {guildId ? "Announcements" : "My reminders"}
          </h2>
          <button
            className="button"
            type="button"
            disabled={saving}
            onClick={() => {
              if (dirty && !window.confirm('Discard unsaved changes to this schedule?')) return;
              setSelected(undefined);
              setVersion((value) => value + 1);
              setNotice("");
            }}
          >
            New schedule
          </button>
        </div>
        <p className="muted mt-2">
          Browse active schedules or stopped and completed history. Cancelling stops pending deliveries;
          a post already being sent may still arrive.
        </p>
        <ListNavigation
          label="Schedule pages"
          view={view}
          onViewChange={(next) => {
            setView(next);
            setCursors([]);
          }}
          page={cursors.length + 1}
          hasNext={Boolean(report.data?.nextCursor)}
          pending={report.isFetching}
          onPrevious={() => setCursors((values) => values.slice(0, -1))}
          onNext={() => {
            const nextCursor = report.data?.nextCursor;
            if (nextCursor) setCursors((values) => [...values, nextCursor]);
          }}
        />
        {notice ? (
          <p role="status" className="status-panel mt-3">
            {notice}
          </p>
        ) : null}
        {report.error || cancel.error ? (
          <p role="alert" className="mt-3 text-rose-200">
            {(report.error ? dashboardError(report.error, "Schedule Manager", false) : undefined) || (cancel.error ? dashboardError(cancel.error, "Schedule Manager", true) : undefined)}
          </p>
        ) : null}
        {report.isLoading ? (
          <p role="status" className="muted mt-3">
            Loading schedules…
          </p>
        ) : null}
        <ul className="mt-3 divide-y divide-white/10">
          {report.data?.posts.map((post) => (
            <li key={post.id} className="py-4">
              <h3 className="font-semibold">{post.title}</h3>
              <p className="muted">
                {post.enabled ? "Enabled" : "Stopped or completed"} ·{" "}
                {new Intl.DateTimeFormat("en-PH", {
                  timeZone: post.timeZone,
                  dateStyle: "medium",
                  timeStyle: "short",
                }).format(post.nextAt)}{" "}
                ({post.timeZone})
              </p>
              {post.deliveries[0] ? (
                <p className="muted mt-1">
                  Last delivery: {post.deliveries[0].status}
                  {post.deliveries[0].error
                    ? " · " + post.deliveries[0].error
                    : ""}
                </p>
              ) : null}
              <div className="mt-3 flex gap-3">
                <button
                  className="button"
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    if (dirty && !window.confirm('Discard unsaved changes to this schedule?')) return;
                    setSelected(post);
                    setVersion((value) => value + 1);
                  }}
                >
                  Edit
                </button>
                <button
                  className="button"
                  type="button"
                  disabled={
                    (!post.enabled &&
                      !post.deliveries.some(
                        (delivery) => delivery.status === "PENDING"
                      )) ||
                    cancel.isLoading
                    || saving
                  }
                  onClick={() => {
                    if (selected?.id === post.id && dirty && !window.confirm('Discard unsaved changes to this schedule before cancelling it?')) return;
                    if (
                      window.confirm(
                        "Cancel this schedule? A delivery already being sent may still arrive."
                      )
                    )
                      cancel.mutate({ id: post.id, guildId });
                  }}
                >
                  Cancel
                </button>
              </div>
            </li>
          ))}
        </ul>
        {report.data?.posts.length === 0 ? (
          <p className="muted mt-4">No {view === "active" ? "active schedules" : "stopped or completed schedules"} on this page.</p>
        ) : null}
      </section>
      <Editor
        key={version}
        guildId={guildId}
        post={selected}
        onDirtyChange={setDirty}
        onSavingChange={setSaving}
        onSaved={(post) => {
          setSelected(post);
          setVersion((value) => value + 1);
          setNotice(
            "Schedule saved. Check its delivery status after the due time."
          );
          refresh();
        }}
      />
    </div>
  );
}
