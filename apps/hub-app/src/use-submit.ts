import { useState } from 'react';
import { ApiError } from './clients.js';

export type ErrorMessages = Partial<Record<number, string>>;

export const SESSION_ENDED = 'Your session has ended. Sign in again.';

function describeError(error: unknown, messages: ErrorMessages): string {
  if (!(error instanceof ApiError)) return 'Cannot reach the Hub. Check the network and try again.';
  const { status } = error.problem;
  if (status === 429) return 'Too many tries. Wait a moment and try again.';
  return messages[status] ?? 'The Hub had an error. Try again.';
}

export function useSubmit(messages: ErrorMessages) {
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  async function run(action: () => Promise<void>) {
    setError('');
    setPending(true);
    try {
      await action();
    } catch (caught) {
      setError(describeError(caught, messages));
    } finally {
      setPending(false);
    }
  }

  return { error, setError, pending, run };
}
