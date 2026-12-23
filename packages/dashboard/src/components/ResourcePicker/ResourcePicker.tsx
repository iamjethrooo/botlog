import { useId, useState } from 'react';

type Option = { id: string; name: string };
type Props = {
  label: string;
  options: Option[];
  disabled?: boolean;
  required?: boolean;
} & ({ multiple: true; value: string[]; onChange: (value: string[]) => void } |
  { multiple?: false; value: string; onChange: (value: string) => void });

export default function ResourcePicker(props: Props) {
  const { label, options, disabled, required } = props;
  const [search, setSearch] = useState('');
  const id = useId();
  const selected = props.multiple ? props.value : props.value ? [props.value] : [];
  const missing = selected.filter(value => !options.some(option => option.id === value));
  const visible = options.filter(option => option.name.toLowerCase().includes(search.trim().toLowerCase()));

  return <fieldset className="min-w-0 space-y-2" disabled={disabled}>
    <legend className="mb-2 text-sm font-medium">{label}</legend>
    <input className="field w-full" type="search" aria-label={`Search ${label.toLowerCase()}`}
      placeholder="Search by name" value={search} onChange={event => setSearch(event.target.value)} />
    {props.multiple ? <>
      <p className="muted">{selected.length} selected</p>
      <div className="max-h-40 overflow-y-auto rounded-lg border border-white/10 p-2">
        {[...missing.map(value => ({ id: value, name: `Unavailable selection (${value})` })), ...visible].map(option => (
          <label className="flex min-h-[40px] items-center gap-3 rounded-md px-2 py-1 text-sm hover:bg-white/5" key={option.id}>
            <input type="checkbox" checked={props.value.includes(option.id)} onChange={event => props.onChange(
              event.target.checked ? [...props.value, option.id] : props.value.filter(value => value !== option.id)
            )} />
            <span className="min-w-0 break-words">{option.name}</span>
          </label>
        ))}
        {!visible.length && !missing.length ? <p className="muted p-2">No matches.</p> : null}
      </div>
    </> : <>
      <label htmlFor={id} className="sr-only">{label}</label>
      <select id={id} className="field w-full" required={required} value={props.value} onChange={event => props.onChange(event.target.value)}>
        <option value="">{required ? 'Choose an option' : 'None'}</option>
        {missing.map(value => <option key={value} value={value}>Unavailable selection ({value})</option>)}
        {options.filter(option => option.id === props.value || visible.includes(option)).map(option => (
          <option key={option.id} value={option.id}>{option.name}</option>
        ))}
      </select>
      {!visible.length ? <p className="muted">No matching options. The current selection is preserved.</p> : null}
    </>}
  </fieldset>;
}
