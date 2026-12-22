import { Dialog } from '@headlessui/react';
import { useState, type ReactNode } from 'react';
import { useUnsavedChanges } from '../UnsavedChanges/UnsavedChanges';

export default function ReviewDialog({ title, children, action, pending, error, onClose, onSubmit }: {
  title: string;
  children: ReactNode;
  action: string;
  pending: boolean;
  error?: string;
  onClose: () => void;
  onSubmit: (note: string) => void;
}) {
  const [note, setNote] = useState('');
  useUnsavedChanges(Boolean(note.trim()));
  return <Dialog open onClose={() => { if (!pending) onClose(); }} className="relative z-50">
    <div className="fixed inset-0 bg-black/70" aria-hidden="true" />
    <div className="fixed inset-0 overflow-y-auto p-5 sm:p-10">
      <div className="flex min-h-full items-center justify-center">
        <Dialog.Panel className="surface w-full max-w-lg p-5 sm:p-6">
          <Dialog.Title className="text-xl font-semibold">{title}</Dialog.Title>
          <div className="muted mt-3 space-y-2">{children}</div>
          <form className="mt-5 grid gap-4" onSubmit={event => { event.preventDefault(); onSubmit(note.trim()); }}>
            <label className="grid gap-2 text-sm">What did you verify?
              <textarea className="field min-h-[8rem]" required minLength={5} maxLength={500} disabled={pending}
                value={note} onChange={event => setNote(event.target.value)} />
              <span className="muted">Enter 5–500 characters. This note is saved in the activity history.</span>
            </label>
            {error ? <p role="alert" className="text-sm text-rose-200">{error}</p> : null}
            {pending ? <p role="status" className="muted">Saving your review…</p> : null}
            <div className="flex flex-wrap gap-3">
              <button className="button button-primary" type="submit" disabled={pending || note.trim().length < 5}>{pending ? 'Saving…' : action}</button>
              <button className="button" type="button" disabled={pending} onClick={onClose}>Cancel</button>
            </div>
          </form>
        </Dialog.Panel>
      </div>
    </div>
  </Dialog>;
}
