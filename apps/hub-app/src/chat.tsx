import { SendMessageRequestSchema } from '@hub/contracts/api/ai';
import { useState, type SyntheticEvent } from 'react';
import type { AiClient } from './clients.js';
import { useSubmit } from './use-submit.js';

interface Message {
  author: 'You' | 'Hub';
  text: string;
}

export function Chat({ ai, accessToken }: { ai: AiClient; accessToken: string }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState('');
  const { error, setError, pending, run } = useSubmit(
    'Your session has ended. Reload the page to sign in again.',
  );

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
      const { reply } = await ai.sendMessage(accessToken, request.data);
      setMessages((earlier) => [
        ...earlier,
        { author: 'You', text: request.data.text },
        { author: 'Hub', text: reply },
      ]);
      setDraft('');
    });
  }

  return (
    <main className="chat">
      <h1>Chat</h1>
      <div className="log" role="log" aria-label="Conversation" tabIndex={0}>
        {messages.length === 0 && <p>No messages yet.</p>}
        <ol>
          {messages.map((message, index) => (
            <li key={index}>
              <strong>{message.author}:</strong> {message.text}
            </li>
          ))}
        </ol>
      </div>
      <p role="status">{pending ? 'Waiting for the answer…' : ''}</p>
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
