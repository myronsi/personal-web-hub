import { problem } from '@hub/contracts';
import { SendMessageRequestSchema } from '@hub/contracts/api/ai';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from './app.js';
import { ApiError, type AiClient, type AuthClient } from './clients.js';
import { FAKE_TOTP_CODE, fakeAiClient, fakeAuthClient } from './fake-clients.js';

afterEach(cleanup);

function start(auth: AuthClient = fakeAuthClient, ai: AiClient = fakeAiClient) {
  render(<App auth={auth} ai={ai} />);
  return userEvent.setup();
}

const messageField = () => screen.queryByRole<HTMLInputElement>('textbox', { name: 'Message' });
const alertText = () => screen.getByRole('alert').textContent;

it('signs in and has one chat exchange with the fakes, by keyboard only', async () => {
  const user = start();

  await user.keyboard(`${FAKE_TOTP_CODE}{Enter}`);
  const field = await screen.findByRole('textbox', { name: 'Message' });
  expect(document.activeElement).toBe(field);
  await user.keyboard('Buy oat milk{Enter}');

  await screen.findByText(/Invented answer/);
  expect(screen.getByRole('log', { name: 'Conversation' }).textContent).toContain('Buy oat milk');
  expect(messageField()?.value).toBe('');
  expect(messageField()?.maxLength).toBe(SendMessageRequestSchema.shape.text.maxLength);
  expect(localStorage.length + sessionStorage.length + document.cookie.length).toBe(0);
});

it('stays on sign-in after a wrong code', async () => {
  const user = start();

  await user.type(screen.getByRole('textbox', { name: '6-digit code' }), '000000');
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Sign in' }));
  await user.keyboard('{Enter}');

  expect(alertText()).toBe('Code not accepted.');
  expect(messageField()).toBeNull();
});

it('does not call the service with a code that is not 6 digits', async () => {
  const login = vi.fn<AuthClient['login']>();
  const user = start({ login });

  await user.keyboard('12ab{Enter}');

  expect(alertText()).toBe('Code must be 6 digits');
  expect(login).not.toHaveBeenCalled();
});

it.each([
  [new ApiError(problem(429)), 'Too many tries. Wait a moment and try again.'],
  [new ApiError(problem(500)), 'The Hub had an error. Try again.'],
  [new TypeError('fetch failed'), 'Cannot reach the Hub. Check the network and try again.'],
])('explains a failed sign-in: %s', async (error, text) => {
  const user = start({ login: () => Promise.reject(error) });

  await user.keyboard(`${FAKE_TOTP_CODE}{Enter}`);

  expect(alertText()).toBe(text);
});

it('keeps the typed message when sending fails and never sends an empty one', async () => {
  const sendMessage = vi.fn(() => Promise.reject(new ApiError(problem(401))));
  const user = start(fakeAuthClient, { sendMessage });
  await user.keyboard(`${FAKE_TOTP_CODE}{Enter}`);
  await screen.findByRole('textbox', { name: 'Message' });

  await user.keyboard('   {Enter}');
  expect(sendMessage).not.toHaveBeenCalled();
  await user.keyboard('Call the dentist{Enter}');

  expect(alertText()).toBe('Your session has ended. Reload the page to sign in again.');
  expect(messageField()?.value).toBe('   Call the dentist');
});

it('does not send twice while an answer is pending', async () => {
  const sendMessage = vi.fn<AiClient['sendMessage']>(() => new Promise(() => undefined));
  const user = start(fakeAuthClient, { sendMessage });
  await user.keyboard(`${FAKE_TOTP_CODE}{Enter}`);
  await screen.findByRole('textbox', { name: 'Message' });

  await user.keyboard('Call the dentist{Enter}{Enter}');

  expect(sendMessage).toHaveBeenCalledOnce();
  expect(screen.getByRole('status').textContent).toBe('Waiting for the answer…');
});
