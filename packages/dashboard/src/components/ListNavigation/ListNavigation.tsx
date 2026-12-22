type Props = {
  label: string;
  view: "active" | "history";
  onViewChange: (view: "active" | "history") => void;
  page: number;
  hasNext: boolean;
  pending: boolean;
  onPrevious: () => void;
  onNext: () => void;
};

export default function ListNavigation(props: Props) {
  return (
    <nav aria-label={props.label} className="mt-4 flex flex-wrap items-end gap-3">
      <label className="grid gap-1 text-sm">
        View
        <select
          className="field"
          value={props.view}
          onChange={(event) => props.onViewChange(event.target.value as Props["view"])}
        >
          <option value="active">Active</option>
          <option value="history">History</option>
        </select>
      </label>
      <button
        className="button"
        type="button"
        disabled={props.page === 1 || props.pending}
        onClick={props.onPrevious}
      >
        Previous
      </button>
      <span className="self-center text-sm" aria-live="polite">Page {props.page}</span>
      <button
        className="button"
        type="button"
        disabled={!props.hasNext || props.pending}
        onClick={props.onNext}
      >
        Next
      </button>
    </nav>
  );
}
