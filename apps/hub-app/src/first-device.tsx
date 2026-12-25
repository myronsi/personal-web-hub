import type { Device, SessionResponse, TotpEnrolmentResponse } from '@hub/contracts/api/auth';
import { encode } from 'uqr';
import type { AuthClient } from './clients.js';
import { CodeForm } from './code-form.js';

interface FirstDeviceProps {
  auth: AuthClient;
  device: Device;
  enrolment: TotpEnrolmentResponse;
  onSignedIn: (session: SessionResponse) => void;
  onBack: () => void;
}

function QrCode({ text }: { text: string }) {
  const { size, data } = encode(text, { border: 2 });
  const modules = data.flatMap((row, y) =>
    row.flatMap((dark, x) => (dark ? [`M${x} ${y}h1v1h-1z`] : [])),
  );
  return (
    <svg
      role="img"
      aria-label="QR code for your authenticator app"
      viewBox={`0 0 ${size} ${size}`}
      width="240"
      height="240"
      shapeRendering="crispEdges"
    >
      <rect width={size} height={size} fill="#fff" />
      <path d={modules.join('')} fill="#000" />
    </svg>
  );
}

export function FirstDevice({ auth, device, enrolment, onSignedIn, onBack }: FirstDeviceProps) {
  return (
    <main>
      <h1>Set up this Hub</h1>
      <p>Scan the QR code with your authenticator app, or type the secret into it.</p>
      <QrCode text={enrolment.otpauthUri} />
      <p>
        Secret: <code>{enrolment.secret.match(/.{1,4}/g)?.join(' ')}</code>
      </p>
      <p>Then type the code the app shows.</p>
      <CodeForm
        submitLabel="Confirm"
        messages={{ 401: 'Code not accepted.', 404: 'The setup expired. Go back and start again.' }}
        onCode={async (code) => {
          onSignedIn(await auth.confirm({ enrolmentId: enrolment.enrolmentId, code, device }));
        }}
      />
      <button type="button" onClick={onBack}>
        Back
      </button>
    </main>
  );
}
