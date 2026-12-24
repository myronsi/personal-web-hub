import type { ProblemDetails } from '@hub/contracts';
import type { SendMessageRequest, SendMessageResponse } from '@hub/contracts/api/ai';
import type { LoginRequest, SessionResponse } from '@hub/contracts/api/auth';

export interface AuthClient {
  login(request: LoginRequest): Promise<SessionResponse>;
}

export interface AiClient {
  sendMessage(accessToken: string, request: SendMessageRequest): Promise<SendMessageResponse>;
}

export class ApiError extends Error {
  constructor(readonly problem: ProblemDetails) {
    super(problem.title);
  }
}
