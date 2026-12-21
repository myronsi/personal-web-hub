import { z } from 'zod';
import { ServiceNameSchema } from './services.js';
import { SubjectSchema } from './subject.js';
import { TRACEPARENT_PATTERN } from './trace.js';

export const TraceparentSchema = z
  .string()
  .regex(TRACEPARENT_PATTERN, 'Must be a W3C traceparent (version 00)')
  .meta({ example: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01' });

/**
 * Envelope of every event. `data` carries ids and changed fields only:
 * never secrets and never password-vault content.
 */
export const EventEnvelopeSchema = z
  .object({
    id: z
      .uuid({ version: 'v7' })
      .meta({ description: 'Event id, UUID v7; consumers deduplicate by it' }),
    type: SubjectSchema,
    version: z.number().int().positive().meta({ description: 'Version of the data schema' }),
    occurredAt: z.iso.datetime({ offset: true }),
    source: ServiceNameSchema,
    traceparent: TraceparentSchema,
    data: z.unknown(),
  })
  .meta({ id: 'EventEnvelope' });

export type EventEnvelope<TType extends string = string, TData = unknown> = Omit<
  z.infer<typeof EventEnvelopeSchema>,
  'type' | 'data'
> & {
  type: TType;
  data: TData;
};

/** Builds the typed envelope schema of one event version. */
export function envelopeSchemaFor<
  TType extends string,
  TVersion extends number,
  TData extends z.ZodType,
>(type: TType, version: TVersion, data: TData) {
  return EventEnvelopeSchema.extend({
    type: z.literal(type),
    version: z.literal(version),
    data,
  });
}
