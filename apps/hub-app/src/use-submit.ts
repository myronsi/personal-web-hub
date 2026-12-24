import { useState } from 'react';
import { ApiError } from './clients.js';

function describeError(error: unknown, unauthorized: string): string {
  if (!(error instanceof ApiError)) return 'Cannot reach the Hub. Check the network and try again.';
  if (error.problem.status === 401) return unauthorized;
  if (error.problem.status === 429) return 'Too many tries. Wait a moment and try again.';
  return 'The Hub had an error. Try again.';
}

export function useSubmit(unauthorized: string) {
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  async function run(action: () => Promise<void>) {
    setError('');
    setPending(true);
    try {
      await action();
    } catch (caught) {
      setError(describeError(caught, unauthorized));
    } finally {
      setPending(false);
    }
  }

  return { error, setError, pending, run };
}
