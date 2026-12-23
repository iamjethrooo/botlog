export default function FormActions({ dirty, saving, saved, onDiscard, label, disabled = false }: {
  dirty: boolean;
  saving: boolean;
  saved?: boolean;
  onDiscard: () => void;
  label: string;
  disabled?: boolean;
}) {
  return <div className="flex flex-wrap items-center gap-3">
    <button className="button button-primary" type="submit" disabled={saving || !dirty || disabled}>
      {saving ? 'Saving…' : label}
    </button>
    <button className="button" type="button" disabled={saving || !dirty} onClick={onDiscard}>Discard changes</button>
    <p className={`text-sm ${dirty ? 'text-amber-200' : 'text-emerald-200'}`} role="status">
      {saving ? 'Saving changes…' : dirty ? 'Unsaved changes' : saved ? 'Changes saved.' : ''}
    </p>
  </div>;
}
