import type { Device, SessionResponse, TotpEnrolmentResponse } from '@hub/contracts/api/auth';
import type { AuthClient } from './clients.js';
import { CodeForm } from './code-form.js';
import { useSubmit } from './use-submit.js';

interface SignInProps {
  auth: AuthClient;
  device: Device;
  notice: string;
  onSignedIn: (session: SessionResponse) => void;
  onEnrolment: (enrolment: TotpEnrolmentResponse) => void;
}

export function SignIn({ auth, device, notice, onSignedIn, onEnrolment }: SignInProps) {
  const setup = useSubmit({ 409: 'This Hub is already set up. Sign in with your code.' });

  function startSetup() {
    if (setup.pending) return;
    void setup.run(async () => {
      onEnrolment(await auth.enrol());
    });
  }

  return (
    <main>
      <h1>Personal Web Hub</h1>
      <p role="status">{notice}</p>
      <CodeForm
        submitLabel="Sign in"
        messages={{ 401: 'Code not accepted.' }}
        onCode={async (code) => {
          onSignedIn(await auth.login({ code, device }));
        }}
      />
      <h2>First device?</h2>
      <button type="button" onClick={startSetup} aria-disabled={setup.pending}>
        Set up this Hub
      </button>
      <p role="alert">{setup.error}</p>
    </main>
  );
}
