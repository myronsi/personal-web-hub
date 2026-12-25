import { TotpCodeSchema } from '@hub/contracts/api/auth';
import { useState, type SyntheticEvent } from 'react';
import { useSubmit, type ErrorMessages } from './use-submit.js';

interface CodeFormProps {
  submitLabel: string;
  messages: ErrorMessages;
  onCode: (code: string) => Promise<void>;
}

export function CodeForm({ submitLabel, messages, onCode }: CodeFormProps) {
  const [code, setCode] = useState('');
  const { error, setError, pending, run } = useSubmit(messages);

  function submit(event: SyntheticEvent) {
    event.preventDefault();
    if (pending) return;
    const parsed = TotpCodeSchema.safeParse(code);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? '');
      return;
    }
    void run(() => onCode(parsed.data));
  }

  return (
    <>
      <form onSubmit={submit}>
        <label htmlFor="code">6-digit code</label>
        <input
          id="code"
          value={code}
          onChange={(event) => {
            setCode(event.target.value);
          }}
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          readOnly={pending}
          aria-invalid={error !== ''}
          aria-describedby="code-error"
        />
        <button aria-disabled={pending}>{pending ? 'Checking…' : submitLabel}</button>
      </form>
      <p id="code-error" role="alert">
        {error}
      </p>
    </>
  );
}
