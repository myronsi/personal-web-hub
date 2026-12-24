import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app.js';
import { fakeAiClient, fakeAuthClient } from './fake-clients.js';
import './styles.css';

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App auth={fakeAuthClient} ai={fakeAiClient} />
    </StrictMode>,
  );
}
