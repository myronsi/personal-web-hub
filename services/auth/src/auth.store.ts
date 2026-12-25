import { createHash, randomBytes } from 'node:crypto';
import { newUuidV7, PROBLEM_TYPES, type EventDataInput } from '@hub/contracts';
import type { Device } from '@hub/contracts/api/auth';
import { decryptText, encryptText } from '@hub/crypto';
import {
  DATABASE,
  Outbox,
  OutboxRelay,
  ProblemError,
  type Database,
  type Queryable,
} from '@hub/service-kit';
import { Inject, Injectable } from '@nestjs/common';
import { matchTotp, newTotpSecret } from './totp.js';

export const TOTP_KEY = Symbol('auth:totp-key');
export const ENROLMENT_TTL_SECONDS = 600;
export const LOCK_AFTER_WRONG_CODES = 5;
export const LOCK_WINDOW_SECONDS = 900;
export const DEVICE_IDLE_DAYS = 90;
const DEVICE_TOKEN_BYTES = 32;

type AuditedType =
  'auth.login.succeeded' | 'auth.login.failed' | 'auth.device.registered' | 'auth.device.revoked';
type Failure = EventDataInput<'auth.login.failed'>;

export class SignInLocked extends ProblemError {
  constructor(readonly retryAfterSeconds: number) {
    super(429, {
      type: PROBLEM_TYPES.rateLimited,
      detail: 'Too many wrong codes; sign-in is locked for a while',
    });
  }
}

export interface NewSession {
  userId: string;
  deviceId: string;
  deviceToken: string;
}

export interface Enrolment {
  id: string;
  secret: Buffer;
  expiresAt: Date;
}

export const hashDeviceToken = (token: string): Buffer =>
  createHash('sha256').update(token).digest();

const newDeviceToken = (): string => randomBytes(DEVICE_TOKEN_BYTES).toString('base64url');

const LOCKS = { enrolment: 1, codeAttempts: 2 } as const;

async function takeLock(tx: Queryable, lock: keyof typeof LOCKS): Promise<void> {
  await tx.query("SELECT pg_advisory_xact_lock(hashtext('auth'), $1)", [LOCKS[lock]]);
}

async function ensureNoOwner(db: Queryable): Promise<void> {
  const { rows } = await db.query('SELECT 1 FROM users LIMIT 1');
  if (rows.length > 0) {
    throw ProblemError.conflict('The owner is already enrolled');
  }
}

@Injectable()
export class AuthStore {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(TOTP_KEY) private readonly key: Uint8Array,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(OutboxRelay) private readonly relay: OutboxRelay,
  ) {}

  private seal(secret: Buffer, owner: string): string {
    return encryptText(this.key, secret.toString('base64url'), owner);
  }

  private unseal(sealed: string, owner: string): Buffer {
    return Buffer.from(decryptText(this.key, sealed, owner), 'base64url');
  }

  startEnrolment(): Promise<Enrolment> {
    return this.db.transaction(async (tx) => {
      await takeLock(tx, 'enrolment');
      await ensureNoOwner(tx);
      const enrolment = {
        id: newUuidV7(),
        secret: newTotpSecret(),
        expiresAt: new Date(Date.now() + ENROLMENT_TTL_SECONDS * 1000),
      };
      await tx.query('DELETE FROM totp_enrolments');
      await tx.query(
        'INSERT INTO totp_enrolments (id, sealed_secret, expires_at) VALUES ($1, $2, $3)',
        [
          enrolment.id,
          this.seal(enrolment.secret, `enrolment:${enrolment.id}`),
          enrolment.expiresAt,
        ],
      );
      return enrolment;
    });
  }

  confirmEnrolment(enrolmentId: string, code: string, device: Device): Promise<NewSession> {
    return this.committed(async (tx) => {
      await takeLock(tx, 'enrolment');
      await takeLock(tx, 'codeAttempts');
      const locked = await this.lockedFor(tx, undefined);
      if (locked) {
        return locked;
      }
      await ensureNoOwner(tx);
      const { rows } = await tx.query<{ sealed_secret: string }>(
        'SELECT sealed_secret FROM totp_enrolments WHERE id = $1 AND expires_at > now()',
        [enrolmentId],
      );
      const sealed = rows[0]?.sealed_secret;
      if (sealed === undefined) {
        throw ProblemError.notFound('No pending enrolment with this id; start a new one');
      }
      const secret = this.unseal(sealed, `enrolment:${enrolmentId}`);
      const step = matchTotp(secret, code, Date.now() / 1000, 0);
      if (step === undefined) {
        return this.refuse(tx, { method: 'totp', reason: 'invalid_code' });
      }
      const userId = newUuidV7();
      await tx.query('INSERT INTO users (id) VALUES ($1)', [userId]);
      await tx.query(
        'INSERT INTO totp_credentials (user_id, sealed_secret, last_step) VALUES ($1, $2, $3)',
        [userId, this.seal(secret, `user:${userId}`), step],
      );
      await tx.query('DELETE FROM totp_enrolments');
      return this.signIn(tx, userId, device);
    });
  }

  login(code: string, device: Device): Promise<NewSession> {
    return this.committed(async (tx) => {
      await takeLock(tx, 'codeAttempts');
      const { rows } = await tx.query<{
        user_id: string;
        sealed_secret: string;
        last_step: string;
      }>('SELECT user_id, sealed_secret, last_step FROM totp_credentials');
      const owner = rows[0];
      const locked = await this.lockedFor(tx, owner?.user_id);
      if (locked) {
        return locked;
      }
      const step =
        owner &&
        matchTotp(
          this.unseal(owner.sealed_secret, `user:${owner.user_id}`),
          code,
          Date.now() / 1000,
          Number(owner.last_step),
        );
      if (!owner || step === undefined) {
        return this.refuse(tx, { userId: owner?.user_id, method: 'totp', reason: 'invalid_code' });
      }
      await tx.query('UPDATE totp_credentials SET last_step = $1 WHERE user_id = $2', [
        step,
        owner.user_id,
      ]);
      return this.signIn(tx, owner.user_id, device);
    });
  }

  refresh(deviceToken: string | undefined): Promise<NewSession> {
    return this.committed(async (tx) => {
      const { rows } = await tx.query<{
        id: string;
        user_id: string;
        current: boolean;
        revoked: boolean;
        idle: boolean;
      }>(
        `SELECT id, user_id, token_hash = $1 AS current, revoked_at IS NOT NULL AS revoked,
                last_used_at < now() - make_interval(days => $2) AS idle
           FROM devices
          WHERE id = (SELECT id FROM devices WHERE token_hash = $1
                      UNION ALL
                      SELECT device_id FROM replaced_device_tokens WHERE token_hash = $1
                      LIMIT 1)
            FOR UPDATE`,
        [deviceToken === undefined ? null : hashDeviceToken(deviceToken), DEVICE_IDLE_DAYS],
      );
      const found = rows[0];
      if (!found) {
        return this.refuse(tx, { method: 'device_token', reason: 'invalid_token' });
      }
      const owner = { userId: found.user_id, deviceId: found.id };
      if (!found.revoked && !found.current) {
        await tx.query('UPDATE devices SET revoked_at = now() WHERE id = $1', [found.id]);
        await this.record(tx, 'auth.device.revoked', { ...owner, reason: 'security' });
      }
      if (found.revoked || !found.current || found.idle) {
        const reason = found.revoked || !found.current ? 'revoked' : 'expired';
        return this.refuse(tx, { ...owner, method: 'device_token', reason });
      }
      const next = newDeviceToken();
      await tx.query(
        `INSERT INTO replaced_device_tokens (token_hash, device_id)
         SELECT token_hash, id FROM devices WHERE id = $1`,
        [found.id],
      );
      await tx.query('UPDATE devices SET token_hash = $1, last_used_at = now() WHERE id = $2', [
        hashDeviceToken(next),
        found.id,
      ]);
      return { ...owner, deviceToken: next };
    });
  }

  private async committed<T>(work: (tx: Queryable) => Promise<T | ProblemError>): Promise<T> {
    const result = await this.db.transaction(work);
    this.relay.wake();
    if (result instanceof ProblemError) {
      throw result;
    }
    return result;
  }

  private async lockedFor(
    tx: Queryable,
    userId: string | undefined,
  ): Promise<SignInLocked | undefined> {
    const { rows } = await tx.query<{ retry_after: number }>(
      `SELECT greatest(1, $2 + ceil(extract(epoch FROM at - now())))::int AS retry_after
         FROM audit_log
        WHERE type = 'auth.login.failed' AND data ->> 'reason' = 'invalid_code'
          AND at > now() - make_interval(secs => $2)
        ORDER BY at DESC, id DESC OFFSET $1 LIMIT 1`,
      [LOCK_AFTER_WRONG_CODES - 1, LOCK_WINDOW_SECONDS],
    );
    const retryAfter = rows[0]?.retry_after;
    if (retryAfter === undefined) {
      return undefined;
    }
    await this.record(tx, 'auth.login.failed', { userId, method: 'totp', reason: 'locked' });
    return new SignInLocked(retryAfter);
  }

  private async refuse(tx: Queryable, failure: Failure): Promise<ProblemError> {
    await this.record(tx, 'auth.login.failed', failure);
    return ProblemError.unauthenticated(
      failure.method === 'totp' ? 'The code is not valid' : 'Sign in again with a code',
    );
  }

  private async signIn(tx: Queryable, userId: string, device: Device): Promise<NewSession> {
    const deviceId = newUuidV7();
    const deviceToken = newDeviceToken();
    await tx.query(
      'INSERT INTO devices (id, user_id, name, platform, token_hash) VALUES ($1, $2, $3, $4, $5)',
      [deviceId, userId, device.name, device.platform, hashDeviceToken(deviceToken)],
    );
    await this.record(tx, 'auth.device.registered', {
      userId,
      deviceId,
      platform: device.platform,
    });
    await this.record(tx, 'auth.login.succeeded', { userId, deviceId, method: 'totp' });
    return { userId, deviceId, deviceToken };
  }

  private async record<TType extends AuditedType>(
    tx: Queryable,
    type: TType,
    data: EventDataInput<TType>,
  ): Promise<void> {
    await this.outbox.enqueue(tx, type, data);
    await tx.query('INSERT INTO audit_log (type, data) VALUES ($1, $2)', [
      type,
      JSON.stringify(data),
    ]);
  }
}
