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

async function openChat(ai: AiClient) {
  const user = start(fakeAuthClient, ai);
  await user.keyboard(`${FAKE_TOTP_CODE}{Enter}`);
  await screen.findByRole('textbox', { name: 'Message' });
  return user;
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

it.each(['12ab', '1234567'])('does not sign in with %s as the code', async (code) => {
  const login = vi.fn<AuthClient['login']>();
  const user = start({ ...fakeAuthClient, login });

  await user.keyboard(`${code}{Enter}`);

  expect(alertText()).toBe('Code must be 6 digits');
  expect(login).not.toHaveBeenCalled();
});

it.each([
  [new ApiError(problem(429)), 'Too many tries. Wait a moment and try again.'],
  [new ApiError(problem(500)), 'The Hub had an error. Try again.'],
  [new TypeError('fetch failed'), 'Cannot reach the Hub. Check the network and try again.'],
])('explains a failed sign-in: %s', async (error, text) => {
  const user = start({ ...fakeAuthClient, login: () => Promise.reject(error) });

  await user.keyboard(`${FAKE_TOTP_CODE}{Enter}`);

  expect(alertText()).toBe(text);
});

it('keeps the typed message when sending fails', async () => {
  const user = await openChat({
    sendMessage: () => Promise.reject(new ApiError(problem(401))),
  });

  await user.keyboard('Call the dentist{Enter}');

  expect(alertText()).toBe('Your session has ended. Reload the page to sign in again.');
  expect(messageField()?.value).toBe('Call the dentist');
});

it('asks for a message instead of ignoring an empty one', async () => {
  const sendMessage = vi.fn<AiClient['sendMessage']>();
  const user = await openChat({ sendMessage });

  await user.keyboard('   {Enter}');

  expect(alertText()).toBe('Type a message');
  expect(sendMessage).not.toHaveBeenCalled();
});

it('refuses a pasted message over the limit and keeps all of it', async () => {
  const limit = SendMessageRequestSchema.shape.text.maxLength ?? 0;
  const sendMessage = vi.fn<AiClient['sendMessage']>();
  const user = await openChat({ sendMessage });

  await user.paste('x'.repeat(limit + 1));
  await user.keyboard('{Enter}');

  expect(alertText()).toBe(`Message is longer than ${String(limit)} characters`);
  expect(messageField()?.value).toHaveLength(limit + 1);
  expect(sendMessage).not.toHaveBeenCalled();
});

it('does not send twice while an answer is pending', async () => {
  const sendMessage = vi.fn<AiClient['sendMessage']>(() => new Promise(() => undefined));
  const user = await openChat({ sendMessage });

  await user.keyboard('Call the dentist{Enter}{Enter}');

  expect(sendMessage).toHaveBeenCalledOnce();
  expect(screen.getByRole('status').textContent).toBe('Waiting for the answer…');
});

it('does not sign in twice while the first try is pending', async () => {
  const login = vi.fn<AuthClient['login']>(() => new Promise(() => undefined));
  const user = start({ ...fakeAuthClient, login });

  await user.keyboard(`${FAKE_TOTP_CODE}{Enter}{Enter}`);

  expect(login).toHaveBeenCalledOnce();
});
