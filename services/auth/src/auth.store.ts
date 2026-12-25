import { createHash, randomBytes } from 'node:crypto';
import { newUuidV7 } from '@hub/contracts';
import type { Device } from '@hub/contracts/api/auth';
import { decryptText, encryptText } from '@hub/crypto';
import { DATABASE, ProblemError, type Database, type Queryable } from '@hub/service-kit';
import { Inject, Injectable } from '@nestjs/common';
import { matchTotp, newTotpSecret } from './totp.js';

export const TOTP_KEY = Symbol('auth:totp-key');
export const ENROLMENT_TTL_SECONDS = 600;
const DEVICE_TOKEN_BYTES = 32;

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

const LOCKS = { enrolment: 1 } as const;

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
    return this.db.transaction(async (tx) => {
      await takeLock(tx, 'enrolment');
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
        throw ProblemError.unauthenticated('The code is not valid');
      }
      const userId = newUuidV7();
      await tx.query('INSERT INTO users (id) VALUES ($1)', [userId]);
      await tx.query(
        'INSERT INTO totp_credentials (user_id, sealed_secret, last_step) VALUES ($1, $2, $3)',
        [userId, this.seal(secret, `user:${userId}`), step],
      );
      await tx.query('DELETE FROM totp_enrolments');
      return this.addDevice(tx, userId, device);
    });
  }

  private async addDevice(tx: Queryable, userId: string, device: Device): Promise<NewSession> {
    const deviceId = newUuidV7();
    const deviceToken = randomBytes(DEVICE_TOKEN_BYTES).toString('base64url');
    await tx.query(
      'INSERT INTO devices (id, user_id, name, platform, token_hash) VALUES ($1, $2, $3, $4, $5)',
      [deviceId, userId, device.name, device.platform, hashDeviceToken(deviceToken)],
    );
    return { userId, deviceId, deviceToken };
  }
}
