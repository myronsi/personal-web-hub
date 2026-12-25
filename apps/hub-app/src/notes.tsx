import type { NoteRecord } from '@hub/contracts/api/records';
import { useEffect, useState } from 'react';
import type { RecordsClient } from './clients.js';
import { SESSION_ENDED, useSubmit } from './use-submit.js';

export function Notes({ records, version }: { records: RecordsClient; version: number }) {
  const [notes, setNotes] = useState<NoteRecord[]>([]);
  const [older, setOlder] = useState<string | null>(null);
  const { error, pending, run } = useSubmit({ 401: SESSION_ENDED });

  function load(cursor?: string) {
    void run(async () => {
      const page = await records.list(cursor);
      setNotes((shown) => (cursor === undefined ? page.items : [...shown, ...page.items]));
      setOlder(page.nextCursor);
    });
  }

  useEffect(load, [records, version]);

  return (
    <aside className="notes" aria-labelledby="notes-title">
      <h2 id="notes-title">Notes</h2>
      {notes.length === 0 && !pending && error === '' && <p>No notes yet.</p>}
      <ol>
        {notes.map((note) => (
          <li key={note.id}>
            <strong>{note.fields.title}</strong>{' '}
            <time dateTime={note.createdAt}>{new Date(note.createdAt).toLocaleString()}</time>
          </li>
        ))}
      </ol>
      {older !== null && (
        <button
          type="button"
          aria-disabled={pending}
          onClick={() => {
            if (!pending) load(older);
          }}
        >
          Show older
        </button>
      )}
      <p role="alert">{error}</p>
    </aside>
  );
}
