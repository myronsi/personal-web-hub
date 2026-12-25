import type { ProblemDetails } from '@hub/contracts';
import type { SendMessageRequest, SendMessageResponse } from '@hub/contracts/api/ai';
import type {
  LoginRequest,
  RefreshRequest,
  SessionResponse,
  TotpConfirmRequest,
  TotpEnrolmentResponse,
} from '@hub/contracts/api/auth';
import type { CreateNoteRequest, NoteRecord, NoteRecordPage } from '@hub/contracts/api/records';

export interface AuthClient {
  enrol(): Promise<TotpEnrolmentResponse>;
  confirm(request: TotpConfirmRequest): Promise<SessionResponse>;
  login(request: LoginRequest): Promise<SessionResponse>;
  refresh(request: RefreshRequest): Promise<SessionResponse>;
}

export interface RecordsClient {
  create(request: CreateNoteRequest): Promise<NoteRecord>;
  list(cursor?: string): Promise<NoteRecordPage>;
}

export interface AiClient {
  sendMessage(request: SendMessageRequest): Promise<SendMessageResponse>;
}

export interface Connection {
  ai: AiClient;
  records: RecordsClient;
}

export class ApiError extends Error {
  constructor(readonly problem: ProblemDetails) {
    super(problem.title);
  }
}

export const isUnauthorized = (error: unknown): boolean =>
  error instanceof ApiError && error.problem.status === 401;
