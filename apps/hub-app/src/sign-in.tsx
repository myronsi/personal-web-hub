import { TotpCodeSchema, type SessionResponse } from '@hub/contracts/api/auth';
import { useState, type SyntheticEvent } from 'react';
import type { AuthClient } from './clients.js';
import { useSubmit } from './use-submit.js';

interface SignInProps {
  auth: AuthClient;
  onSignedIn: (session: SessionResponse) => void;
}

export function SignIn({ auth, onSignedIn }: SignInProps) {
  const [code, setCode] = useState('');
  const { error, setError, pending, run } = useSubmit('Code not accepted.');

  function signIn(event: SyntheticEvent) {
    event.preventDefault();
    if (pending) return;
    const parsed = TotpCodeSchema.safeParse(code);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? '');
      return;
    }
    void run(async () => {
      const device = { name: 'Browser', platform: 'web' } as const;
      onSignedIn(await auth.login({ code: parsed.data, device }));
    });
  }

  return (
    <main>
      <h1>Personal Web Hub</h1>
      <form onSubmit={signIn}>
        <label htmlFor="code">6-digit code</label>
        <input
          id="code"
          value={code}
          onChange={(event) => {
            setCode(event.target.value);
          }}
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          autoFocus
          readOnly={pending}
          aria-invalid={error !== ''}
          aria-describedby="code-error"
        />
        <button aria-disabled={pending}>{pending ? 'Signing in…' : 'Sign in'}</button>
      </form>
      <p id="code-error" role="alert">
        {error}
      </p>
    </main>
  );
}
