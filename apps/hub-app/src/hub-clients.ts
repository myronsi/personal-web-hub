import { problem } from '@hub/contracts';
import {
  AUTH_ROUTES,
  SessionResponseSchema,
  TotpEnrolmentResponseSchema,
  type SessionResponse,
} from '@hub/contracts/api/auth';
import { NoteRecordPageSchema, NoteRecordSchema, RECORDS_ROUTES } from '@hub/contracts/api/records';
import {
  ApiError,
  isUnauthorized,
  type AuthClient,
  type Connection,
  type RecordsClient,
} from './clients.js';
import { callHub } from './http.js';
import { notesAiClient } from './notes-ai-client.js';

export function hubAuthClient(origin: string): AuthClient {
  const session = (route: (typeof AUTH_ROUTES)[keyof typeof AUTH_ROUTES], body: unknown) =>
    callHub(origin, { route, schema: SessionResponseSchema, body });
  return {
    enrol: () =>
      callHub(origin, { route: AUTH_ROUTES.totpEnrol, schema: TotpEnrolmentResponseSchema }),
    confirm: (request) => session(AUTH_ROUTES.totpConfirm, request),
    login: (request) => session(AUTH_ROUTES.login, request),
    refresh: (request) => session(AUTH_ROUTES.refresh, request),
  };
}

const RENEWAL_FAILED = 'The session could not be renewed just now; the next try renews it again';

function sessionTokens(first: SessionResponse, auth: AuthClient, onEnded: () => void) {
  let current = first;
  let refreshing: Promise<SessionResponse> | undefined;

  function renewed(stale: SessionResponse): Promise<SessionResponse> {
    if (current !== stale) return Promise.resolve(current);
    refreshing ??= auth
      .refresh({ deviceToken: stale.deviceToken })
      .then((session) => {
        current = session;
        return session;
      })
      .finally(() => {
        refreshing = undefined;
      });
    return refreshing;
  }

  return async function authorized<T>(call: (accessToken: string) => Promise<T>): Promise<T> {
    const used = current;
    try {
      return await call(used.accessToken);
    } catch (error) {
      if (!isUnauthorized(error)) throw error;
    }
    const endedOnRefusal = (error: unknown): never => {
      if (isUnauthorized(error)) onEnded();
      throw error;
    };
    const fresh = await renewed(used).catch((error: unknown) =>
      endedOnRefusal(
        isUnauthorized(error) ? error : new ApiError(problem(503, { detail: RENEWAL_FAILED })),
      ),
    );
    return call(fresh.accessToken).catch(endedOnRefusal);
  };
}

export function connectToHub(
  origin: string,
  auth: AuthClient,
  session: SessionResponse,
  onEnded: () => void,
): Connection {
  const authorized = sessionTokens(session, auth, onEnded);
  const records: RecordsClient = {
    create: (body) =>
      authorized((accessToken) =>
        callHub(origin, {
          route: RECORDS_ROUTES.create,
          schema: NoteRecordSchema,
          body,
          accessToken,
        }),
      ),
    list: (cursor) =>
      authorized((accessToken) =>
        callHub(origin, {
          route: RECORDS_ROUTES.list,
          schema: NoteRecordPageSchema,
          query: cursor === undefined ? {} : { cursor },
          accessToken,
        }),
      ),
  };
  return { records, ai: notesAiClient(records) };
}
