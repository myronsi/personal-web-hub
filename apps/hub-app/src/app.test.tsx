import { problem } from '@hub/contracts';
import { SendMessageRequestSchema } from '@hub/contracts/api/ai';
import type { SessionResponse, TotpEnrolmentResponse } from '@hub/contracts/api/auth';
import type { NoteRecord } from '@hub/contracts/api/records';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from './app.js';
import { ApiError, type AiClient, type AuthClient, type RecordsClient } from './clients.js';
import { connectToHub } from './hub-clients.js';
import { notesAiClient } from './notes-ai-client.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const GOOD_CODE = '123456';
const DEVICE = { name: 'Browser', platform: 'web' } as const;
const SESSION: SessionResponse = {
  accessToken: 'header.payload.signature',
  tokenType: 'Bearer',
  expiresIn: 600,
  userId: 'user-1',
  deviceId: 'device-1',
  deviceToken: 'd'.repeat(32),
};
const ENROLMENT: TotpEnrolmentResponse = {
  enrolmentId: '01900000-0000-7000-8000-000000000001',
  secret: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',
  otpauthUri: 'otpauth://totp/Hub:owner?secret=ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',
  expiresAt: '2026-12-25T12:00:00Z',
};

const unauthorized = () => Promise.reject(new ApiError(problem(401)));
const byCode = ({ code }: { code: string }) =>
  code === GOOD_CODE ? Promise.resolve(SESSION) : unauthorized();

function stubAuth(overrides: Partial<AuthClient> = {}): AuthClient {
  return {
    enrol: () => Promise.resolve(ENROLMENT),
    confirm: byCode,
    login: byCode,
    refresh: unauthorized,
    ...overrides,
  };
}

function noteFor(text: string, index: number): NoteRecord {
  const at = new Date(Date.UTC(2026, 11, 25, 9, index)).toISOString();
  return {
    id: `records:note:n${String(index)}`,
    type: 'note',
    revision: 1,
    fields: { title: text, body: text },
    createdAt: at,
    createdBy: 'user',
    updatedAt: at,
  };
}

function memoryRecords(): RecordsClient & { saved: NoteRecord[] } {
  const saved: NoteRecord[] = [];
  return {
    saved,
    create: vi.fn<RecordsClient['create']>((request) => {
      const note = { ...noteFor(request.fields.title, saved.length), fields: request.fields };
      saved.push(note);
      return Promise.resolve(note);
    }),
    list: () => Promise.resolve({ items: saved.toReversed(), nextCursor: null }),
  };
}

function start(options: { auth?: AuthClient; ai?: AiClient; records?: RecordsClient } = {}) {
  const records = options.records ?? memoryRecords();
  const session: { end: () => void } = { end: () => undefined };
  const auth = options.auth ?? stubAuth();
  render(
    <App
      auth={auth}
      device={DEVICE}
      connect={(_session, onEnded) => {
        session.end = onEnded;
        return { records, ai: options.ai ?? notesAiClient(records) };
      }}
    />,
  );
  return { user: userEvent.setup(), session };
}

async function openChat(options: { ai?: AiClient; records?: RecordsClient } = {}) {
  const started = start(options);
  await started.user.keyboard(`${GOOD_CODE}{Enter}`);
  await screen.findByRole('textbox', { name: 'Message' });
  return started;
}

const messageField = () => screen.queryByRole<HTMLInputElement>('textbox', { name: 'Message' });

const RENEWED: SessionResponse = { ...SESSION, accessToken: 'renewed.access.token' };

async function chatWithHub(refresh: AuthClient['refresh']) {
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: URL, init: RequestInit) => {
      if (init.method === 'GET') return Promise.resolve(json(200, { items: [], nextCursor: null }));
      const renewed =
        new Headers(init.headers).get('authorization') === 'Bearer renewed.access.token';
      return Promise.resolve(
        renewed ? json(201, noteFor('Call the dentist', 1)) : json(401, problem(401)),
      );
    }),
  );
  const renew = vi.fn(refresh);
  const auth = stubAuth({ refresh: renew });
  render(
    <App
      auth={auth}
      device={DEVICE}
      connect={(session, onEnded) => connectToHub('http://hub.test', auth, session, onEnded)}
    />,
  );
  const user = userEvent.setup();
  await user.keyboard(`${GOOD_CODE}{Enter}`);
  await screen.findByRole('textbox', { name: 'Message' });
  await user.keyboard('Call the dentist');
  return { user, refresh: renew };
}
const codeField = () => screen.getByRole('textbox', { name: '6-digit code' });

it('signs in and saves a message as a note, by keyboard only, with no invented answer', async () => {
  const login = vi.fn(byCode);
  const records = memoryRecords();
  const { user } = start({ auth: stubAuth({ login }), records });

  await user.keyboard(`${GOOD_CODE}{Enter}`);
  const field = await screen.findByRole('textbox', { name: 'Message' });
  expect(document.activeElement).toBe(field);
  await user.keyboard('Buy oat milk{Enter}');

  const log = screen.getByRole('log', { name: 'Conversation' });
  await within(log).findByText('Saved as a note');
  expect(log.textContent).toBe('Buy oat milkSaved as a note');
  expect(records.saved.map((note) => note.fields.body)).toEqual(['Buy oat milk']);
  const notes = screen.getByRole('complementary', { name: 'Notes' });
  await within(notes).findByText('Buy oat milk');
  expect(messageField()?.value).toBe('');
  expect(login).toHaveBeenCalledWith({ code: GOOD_CODE, device: DEVICE });
  expect(screen.getAllByRole('textbox')).toHaveLength(1);
  expect(localStorage.length + sessionStorage.length + document.cookie.length).toBe(0);
});

it('lists notes newest first and loads older ones', async () => {
  const records = memoryRecords();
  const newest = { items: [noteFor('Newest', 3), noteFor('Middle', 2)], nextCursor: 'page-2' };
  const oldest = { items: [noteFor('Oldest', 1)], nextCursor: null };
  const list = vi.fn<RecordsClient['list']>((cursor) =>
    Promise.resolve(cursor === 'page-2' ? oldest : newest),
  );
  const { user } = await openChat({ records: { ...records, list } });

  await user.click(await screen.findByRole('button', { name: 'Show older' }));

  const notes = screen.getByRole('complementary', { name: 'Notes' });
  await within(notes).findByText('Oldest');
  const titles = within(notes)
    .getAllByRole('listitem')
    .map((item) => item.firstChild?.textContent);
  expect(titles).toEqual(['Newest', 'Middle', 'Oldest']);
  expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
});

it('sets up the first device with the QR code, the secret and a code', async () => {
  const confirm = vi.fn(byCode);
  const { user } = start({ auth: stubAuth({ confirm }) });

  await user.click(screen.getByRole('button', { name: 'Set up this Hub' }));
  expect(screen.getByRole('img', { name: 'QR code for your authenticator app' })).toBeTruthy();
  expect(screen.getByText('ABCD EFGH IJKL MNOP QRST UVWX YZ23 4567')).toBeTruthy();
  await user.type(codeField(), `${GOOD_CODE}{Enter}`);

  await screen.findByRole('textbox', { name: 'Message' });
  expect(confirm).toHaveBeenCalledWith({
    enrolmentId: ENROLMENT.enrolmentId,
    code: GOOD_CODE,
    device: DEVICE,
  });
});

it('says when the Hub is already set up', async () => {
  const conflict = () => Promise.reject(new ApiError(problem(409)));
  const { user } = start({ auth: stubAuth({ enrol: conflict }) });

  await user.click(screen.getByRole('button', { name: 'Set up this Hub' }));

  await screen.findByText('This Hub is already set up. Sign in with your code.');
});

it('says when the setup has expired', async () => {
  const expired = () => Promise.reject(new ApiError(problem(404)));
  const { user } = start({ auth: stubAuth({ confirm: expired }) });

  await user.click(screen.getByRole('button', { name: 'Set up this Hub' }));
  await user.type(codeField(), `${GOOD_CODE}{Enter}`);

  await screen.findByText('The setup expired. Go back and start again.');
});

it('stays on sign-in after a wrong code', async () => {
  const { user } = start();

  await user.type(codeField(), '000000');
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Sign in' }));
  await user.keyboard('{Enter}');

  await screen.findByText('Code not accepted.');
  expect(messageField()).toBeNull();
});

it.each(['12ab', '1234567'])('does not sign in with %s as the code', async (code) => {
  const login = vi.fn<AuthClient['login']>();
  const { user } = start({ auth: stubAuth({ login }) });

  await user.keyboard(`${code}{Enter}`);

  expect(screen.getByText('Code must be 6 digits')).toBeTruthy();
  expect(login).not.toHaveBeenCalled();
});

it.each([
  [new ApiError(problem(429)), 'Too many tries. Wait a moment and try again.'],
  [new ApiError(problem(500)), 'The Hub had an error. Try again.'],
  [new TypeError('Failed to fetch'), 'Cannot reach the Hub. Check the network and try again.'],
])('explains a failed sign-in: %s', async (error, text) => {
  const { user } = start({ auth: stubAuth({ login: () => Promise.reject(error) }) });

  await user.keyboard(`${GOOD_CODE}{Enter}`);

  await screen.findByText(text);
});

it('keeps the typed message when saving fails', async () => {
  const { user } = await openChat({
    ai: { sendMessage: () => Promise.reject(new TypeError('Failed to fetch')) },
  });

  await user.keyboard('Call the dentist{Enter}');

  await screen.findByText('Cannot reach the Hub. Check the network and try again.');
  expect(messageField()?.value).toBe('Call the dentist');
});

it('goes back to sign-in when the session ends', async () => {
  const { session } = await openChat();

  session.end();

  await screen.findByText('Your session has ended. Sign in again.');
  expect(messageField()).toBeNull();
  expect(screen.queryByRole('complementary', { name: 'Notes' })).toBeNull();
});

it('keeps the session and the text while the Hub cannot renew it, then saves', async () => {
  const failures = [
    new ApiError(problem(503)),
    new ApiError(problem(429)),
    new TypeError('Failed to fetch'),
  ];
  const { user, refresh } = await chatWithHub(() => {
    const failure = failures.shift();
    return failure ? Promise.reject(failure) : Promise.resolve(RENEWED);
  });

  for (let attempt = 1; attempt <= 3; attempt++) {
    await user.keyboard('{Enter}');
    await vi.waitFor(() => {
      expect(refresh).toHaveBeenCalledTimes(attempt);
    });
    await screen.findByText('The Hub had an error. Try again.');
    await vi.waitFor(() => {
      expect(screen.queryByText('Saving…')).toBeNull();
    });
    expect(messageField()?.value).toBe('Call the dentist');
  }
  await user.keyboard('{Enter}');

  await screen.findByText('Saved as a note');
  expect(refresh).toHaveBeenCalledTimes(4);
});

it('signs out when the Hub refuses the renewal with 401', async () => {
  const { user } = await chatWithHub(() => Promise.reject(new ApiError(problem(401))));

  await user.keyboard('{Enter}');

  await screen.findByText('Your session has ended. Sign in again.');
  expect(messageField()).toBeNull();
});

it('asks for a message instead of ignoring an empty one', async () => {
  const sendMessage = vi.fn<AiClient['sendMessage']>();
  const { user } = await openChat({ ai: { sendMessage } });

  await user.keyboard('   {Enter}');

  expect(screen.getByText('Type a message')).toBeTruthy();
  expect(sendMessage).not.toHaveBeenCalled();
});

it('refuses a pasted message over the limit and keeps all of it', async () => {
  const limit = SendMessageRequestSchema.shape.text.maxLength ?? 0;
  const sendMessage = vi.fn<AiClient['sendMessage']>();
  const { user } = await openChat({ ai: { sendMessage } });

  await user.paste('x'.repeat(limit + 1));
  await user.keyboard('{Enter}');

  expect(screen.getByText(`Message is longer than ${String(limit)} characters`)).toBeTruthy();
  expect(messageField()?.value).toHaveLength(limit + 1);
  expect(sendMessage).not.toHaveBeenCalled();
});

it('does not save twice while the first save is pending', async () => {
  const sendMessage = vi.fn<AiClient['sendMessage']>(() => new Promise(() => undefined));
  const { user } = await openChat({ ai: { sendMessage } });

  await user.keyboard('Call the dentist{Enter}{Enter}');

  expect(sendMessage).toHaveBeenCalledOnce();
  expect(screen.getByText('Saving…')).toBeTruthy();
});

it('does not sign in twice while the first try is pending', async () => {
  const login = vi.fn<AuthClient['login']>(() => new Promise(() => undefined));
  const { user } = start({ auth: stubAuth({ login }) });

  await user.keyboard(`${GOOD_CODE}{Enter}{Enter}`);

  expect(login).toHaveBeenCalledOnce();
});
