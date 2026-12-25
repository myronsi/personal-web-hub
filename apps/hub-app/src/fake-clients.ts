import { problem } from '@hub/contracts';
import { SendMessageRequestSchema, SendMessageResponseSchema } from '@hub/contracts/api/ai';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  LoginRequestSchema,
  SessionResponseSchema,
} from '@hub/contracts/api/auth';
import { ApiError, type AiClient, type AuthClient } from './clients.js';

export const FAKE_TOTP_CODE = '123456';

const notInTheFake = () => Promise.reject(new ApiError(problem(404)));

export const fakeAuthClient: AuthClient = {
  enrol: notInTheFake,
  confirm: notInTheFake,
  refresh: notInTheFake,
  login(request) {
    if (LoginRequestSchema.parse(request).code !== FAKE_TOTP_CODE) {
      return Promise.reject(new ApiError(problem(401)));
    }
    return Promise.resolve(
      SessionResponseSchema.parse({
        accessToken: 'fake.access.token',
        tokenType: 'Bearer',
        expiresIn: ACCESS_TOKEN_TTL_SECONDS,
        userId: 'fake-user',
        deviceId: 'fake-device',
        deviceToken: 'fake'.repeat(8),
      }),
    );
  },
};

export const fakeAiClient: AiClient = {
  sendMessage(request) {
    const { text } = SendMessageRequestSchema.parse(request);
    return Promise.resolve(
      SendMessageResponseSchema.parse({
        reply: `Invented answer: I noted “${text}”.`,
        recordId: null,
      }),
    );
  },
};
