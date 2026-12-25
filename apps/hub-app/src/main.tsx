import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app.js';
import { currentDevice } from './device.js';
import { hubOrigin } from './http.js';
import { connectToHub, hubAuthClient } from './hub-clients.js';
import './styles.css';

const origin = hubOrigin(import.meta.env.VITE_HUB_ORIGIN);
const auth = hubAuthClient(origin);
const device = currentDevice('__TAURI_INTERNALS__' in window, navigator.userAgent);

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App
        auth={auth}
        device={device}
        connect={(session, onEnded) => connectToHub(origin, auth, session, onEnded)}
      />
    </StrictMode>,
  );
}
