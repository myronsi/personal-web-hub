import { formatGlobalId } from '@hub/contracts';
import type { NoteFields, NoteRecord, NoteVersion } from '@hub/contracts/api/records';
import { DATABASE, Outbox, type Database, type Queryable } from '@hub/service-kit';
import { Inject, Injectable } from '@nestjs/common';

export interface Author {
  ownerId: string;
  createdBy: 'user' | 'ai';
}

interface Row {
  id: string;
  created_at: Date;
  created_by: Author['createdBy'];
  updated_at: Date;
  revision: number;
  fields: NoteFields;
  saved_at: Date;
  saved_by: Author['createdBy'];
}

const SELECT = `SELECT r.id, r.created_at, r.created_by, r.updated_at, v.revision, v.fields,
  v.created_at AS saved_at, v.created_by AS saved_by
  FROM records r JOIN record_versions v ON v.record_id = r.id WHERE r.owner_id = $1`;

const globalId = (id: string) => formatGlobalId({ service: 'records', type: 'note', id });

const toRecord = (row: Row): NoteRecord => ({
  id: globalId(row.id),
  type: 'note',
  revision: row.revision,
  fields: row.fields,
  createdAt: row.created_at.toISOString(),
  createdBy: row.created_by,
  updatedAt: row.updated_at.toISOString(),
});

const toVersion = (row: Row): NoteVersion => ({
  recordId: globalId(row.id),
  revision: row.revision,
  fields: row.fields,
  createdAt: row.saved_at.toISOString(),
  createdBy: row.saved_by,
});

function page<T>(rows: Row[], limit: number, map: (row: Row) => T, cursor: (row: Row) => string) {
  const last = rows.length > limit ? rows[limit - 1] : undefined;
  return {
    items: rows.slice(0, limit).map(map),
    nextCursor: last ? Buffer.from(cursor(last)).toString('base64url') : null,
  };
}

@Injectable()
export class NotesStore {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(Outbox) private readonly outbox: Outbox,
  ) {}

  async create(
    tx: Queryable,
    author: Author,
    id: string,
    fields: NoteFields,
  ): Promise<{ note: NoteRecord; created: boolean } | 'conflict'> {
    const { rowCount } = await tx.query(
      `INSERT INTO records (id, owner_id, type, revision, created_by) VALUES ($1, $2, $3, 1, $4)
       ON CONFLICT (id) DO NOTHING`,
      [id, author.ownerId, 'note', author.createdBy],
    );
    if (rowCount) {
      const note = await this.saveVersion(tx, author, id, 1, fields, Object.keys(fields));
      return { note, created: true };
    }
    const { rows } = await tx.query(
      `SELECT 1 FROM records r JOIN record_versions v ON v.record_id = r.id
       WHERE r.id = $1 AND r.owner_id = $2 AND r.type = $3 AND v.revision = 1 AND v.fields = $4`,
      [id, author.ownerId, 'note', fields],
    );
    if (!rows[0]) {
      return 'conflict';
    }
    return { note: (await this.get(tx, author.ownerId, id)) as NoteRecord, created: false };
  }

  async update(
    tx: Queryable,
    author: Author,
    id: string,
    baseRevision: number,
    changes: Partial<NoteFields>,
  ): Promise<NoteRecord | 'not_found' | 'conflict'> {
    const { rows } = await tx.query<{ revision: number }>(
      'SELECT revision FROM records WHERE id = $1 AND owner_id = $2 FOR UPDATE',
      [id, author.ownerId],
    );
    if (!rows[0]) {
      return 'not_found';
    }
    if (rows[0].revision !== baseRevision) {
      return 'conflict';
    }
    const current = (await this.get(tx, author.ownerId, id)) as NoteRecord;
    const revision = baseRevision + 1;
    await tx.query('UPDATE records SET revision = $2, updated_at = now() WHERE id = $1', [
      id,
      revision,
    ]);
    const fields = { ...current.fields, ...changes };
    return this.saveVersion(tx, author, id, revision, fields, Object.keys(changes));
  }

  async get(db: Queryable, ownerId: string, id: string) {
    const { rows } = await db.query<Row>(`${SELECT} AND r.id = $2 AND v.revision = r.revision`, [
      ownerId,
      id,
    ]);
    return rows[0] && toRecord(rows[0]);
  }

  async list(ownerId: string, limit: number, afterId?: string) {
    const { rows } = await this.db.query<Row>(
      `${SELECT} AND v.revision = r.revision AND ($2::uuid IS NULL OR r.id < $2)
       ORDER BY r.id DESC LIMIT $3`,
      [ownerId, afterId ?? null, limit + 1],
    );
    return page(rows, limit, toRecord, (row) => row.id);
  }

  async history(ownerId: string, id: string, limit: number, beforeRevision?: number) {
    const { rows } = await this.db.query<Row>(
      `${SELECT} AND r.id = $2 AND ($3::int IS NULL OR v.revision < $3)
       ORDER BY v.revision DESC LIMIT $4`,
      [ownerId, id, beforeRevision ?? null, limit + 1],
    );
    if (rows.length === 0 && !(await this.get(this.db, ownerId, id))) {
      return undefined;
    }
    return page(rows, limit, toVersion, (row) => String(row.revision));
  }

  private async saveVersion(
    tx: Queryable,
    author: Author,
    id: string,
    revision: number,
    fields: NoteFields,
    changedFields: string[],
  ): Promise<NoteRecord> {
    await tx.query(
      'INSERT INTO record_versions (record_id, revision, fields, created_by) VALUES ($1, $2, $3, $4)',
      [id, revision, fields, author.createdBy],
    );
    const event = { recordId: globalId(id), recordType: 'note', revision, changedFields };
    await (revision === 1
      ? this.outbox.enqueue(tx, 'records.record.created', { ...event, createdBy: author.createdBy })
      : this.outbox.enqueue(tx, 'records.record.updated', {
          ...event,
          updatedBy: author.createdBy,
        }));
    return (await this.get(tx, author.ownerId, id)) as NoteRecord;
  }
}
