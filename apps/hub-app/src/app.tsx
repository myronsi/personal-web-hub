import type { Device, SessionResponse, TotpEnrolmentResponse } from '@hub/contracts/api/auth';
import { useState } from 'react';
import { Chat } from './chat.js';
import type { AuthClient, Connection } from './clients.js';
import { FirstDevice } from './first-device.js';
import { Notes } from './notes.js';
import { SignIn } from './sign-in.js';
import { SESSION_ENDED } from './use-submit.js';

export interface AppProps {
  auth: AuthClient;
  device: Device;
  connect: (session: SessionResponse, onEnded: () => void) => Connection;
}

export function App({ auth, device, connect }: AppProps) {
  const [connection, setConnection] = useState<Connection>();
  const [enrolment, setEnrolment] = useState<TotpEnrolmentResponse>();
  const [notice, setNotice] = useState('');
  const [saved, setSaved] = useState(0);

  function signedIn(session: SessionResponse) {
    setEnrolment(undefined);
    setNotice('');
    setConnection(
      connect(session, () => {
        setConnection(undefined);
        setNotice(SESSION_ENDED);
      }),
    );
  }

  if (connection) {
    return (
      <div className="hub">
        <Chat
          ai={connection.ai}
          onSaved={() => {
            setSaved((count) => count + 1);
          }}
        />
        <Notes records={connection.records} version={saved} />
      </div>
    );
  }
  if (enrolment) {
    return (
      <FirstDevice
        auth={auth}
        device={device}
        enrolment={enrolment}
        onSignedIn={signedIn}
        onBack={() => {
          setEnrolment(undefined);
        }}
      />
    );
  }
  return (
    <SignIn
      auth={auth}
      device={device}
      notice={notice}
      onSignedIn={signedIn}
      onEnrolment={setEnrolment}
    />
  );
}
