import { formatGlobalId, newUuidV7 } from '@hub/contracts';
import {
  AllowPrincipals,
  CurrentPrincipal,
  DATABASE,
  Outbox,
  OutboxRelay,
  ProblemError,
  RequireScopes,
  ZodValidationPipe,
  type Database,
  type Principal,
} from '@hub/service-kit';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { CreateRecordSchema, type CreateRecord, type RecordDto } from './records.schemas.js';

interface RecordRow {
  id: string;
  type: string;
  title: string;
  created_at: Date | string;
}

function toDto(row: RecordRow): RecordDto {
  return {
    id: formatGlobalId({ service: 'records', type: row.type, id: row.id }),
    type: row.type,
    title: row.title,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

@Controller('v1/records')
export class RecordsController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(OutboxRelay) private readonly relay: OutboxRelay,
  ) {}

  /** User endpoint (the default): the change and its event commit in one transaction. */
  @Post()
  @HttpCode(201)
  async create(
    @Body(new ZodValidationPipe(CreateRecordSchema)) body: CreateRecord,
    @CurrentPrincipal() principal: Principal,
  ): Promise<RecordDto> {
    const id = newUuidV7();
    const row = await this.db.transaction(async (tx) => {
      const inserted = await tx.query<RecordRow>(
        'INSERT INTO records (id, type, title) VALUES ($1, $2, $3) RETURNING id, type, title, created_at',
        [id, body.type, body.title],
      );
      const created = inserted.rows[0];
      if (!created) {
        throw new Error('insert returned no row');
      }
      await this.outbox.enqueue(tx, 'records.record.created', {
        recordId: formatGlobalId({ service: 'records', type: body.type, id }),
        recordType: body.type,
        revision: 1,
        changedFields: ['title'],
        createdBy: principal.kind === 'service' ? 'ai' : 'user',
      });
      return created;
    });
    this.relay.wake();
    return toDto(row);
  }

  /** Readable by the user and by services holding `records:read` (e.g. ai). */
  @Get(':id')
  @AllowPrincipals('user', 'service')
  @RequireScopes('records:read')
  async get(@Param('id', new ParseUUIDPipe()) id: string): Promise<RecordDto> {
    const { rows } = await this.db.query<RecordRow>(
      'SELECT id, type, title, created_at FROM records WHERE id = $1',
      [id],
    );
    const row = rows[0];
    if (!row) {
      throw ProblemError.notFound(`Record ${id} does not exist`);
    }
    return toDto(row);
  }
}
