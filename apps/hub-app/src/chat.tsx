import { SendMessageRequestSchema, type SendMessageResponse } from '@hub/contracts/api/ai';
import { useState, type SyntheticEvent } from 'react';
import type { AiClient } from './clients.js';
import { SESSION_ENDED, useSubmit } from './use-submit.js';

interface Exchange extends SendMessageResponse {
  text: string;
}

export function Chat({ ai, onSaved }: { ai: AiClient; onSaved: () => void }) {
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const [draft, setDraft] = useState('');
  const { error, setError, pending, run } = useSubmit({ 401: SESSION_ENDED });

  function send(event: SyntheticEvent) {
    event.preventDefault();
    const request = SendMessageRequestSchema.safeParse({ text: draft });
    if (pending) return;
    if (!request.success) {
      const issue = request.error.issues[0];
      setError(
        issue?.code === 'too_big'
          ? `Message is longer than ${String(issue.maximum)} characters`
          : 'Type a message',
      );
      return;
    }
    void run(async () => {
      const response = await ai.sendMessage(request.data);
      setExchanges((earlier) => [...earlier, { text: request.data.text, ...response }]);
      setDraft('');
      if (response.recordId !== null) onSaved();
    });
  }

  return (
    <main className="chat">
      <h1>Chat</h1>
      <div className="log" role="log" aria-label="Conversation" tabIndex={0}>
        {exchanges.length === 0 && <p>No messages yet.</p>}
        <ol>
          {exchanges.map((exchange, index) => (
            <li key={index}>
              <p className="message">{exchange.text}</p>
              {exchange.recordId !== null && <p className="card">Saved as a note</p>}
              {exchange.reply !== '' && <p>{exchange.reply}</p>}
            </li>
          ))}
        </ol>
      </div>
      <p role="status">{pending ? 'Saving…' : ''}</p>
      <p role="alert">{error}</p>
      <form onSubmit={send}>
        <label htmlFor="message">Message</label>
        <input
          id="message"
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
          }}
          autoComplete="off"
          autoFocus
          readOnly={pending}
        />
        <button aria-disabled={pending}>Send</button>
      </form>
    </main>
  );
}
