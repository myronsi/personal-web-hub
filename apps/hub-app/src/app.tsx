import type { SessionResponse } from '@hub/contracts/api/auth';
import { useState } from 'react';
import { Chat } from './chat.js';
import type { AiClient, AuthClient } from './clients.js';
import { SignIn } from './sign-in.js';

export function App({ auth, ai }: { auth: AuthClient; ai: AiClient }) {
  const [session, setSession] = useState<SessionResponse>();
  return session ? (
    <Chat ai={ai} accessToken={session.accessToken} />
  ) : (
    <SignIn auth={auth} onSignedIn={setSession} />
  );
}
