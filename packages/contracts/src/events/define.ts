import type { z } from 'zod';
import { envelopeSchemaFor } from '../envelope.js';
import { parseSubject } from '../subject.js';

export interface EventDefinition<
  TType extends string = string,
  TVersion extends number = number,
  TData extends z.ZodType = z.ZodType,
> {
  readonly type: TType;
  readonly version: TVersion;
  /** The service that publishes the event: the first segment of the subject. */
  readonly source: string;
  readonly description: string;
  readonly data: TData;
  readonly envelope: ReturnType<typeof envelopeSchemaFor<TType, TVersion, TData>>;
}

/**
 * Declares one version of an event. Data schemas must be strict objects, so an
 * unexpected field (for example a secret) makes `createEvent` throw instead of leaking.
 */
export function defineEvent<TType extends string, TVersion extends number, TData extends z.ZodType>(
  type: TType,
  version: TVersion,
  data: TData,
  description: string,
): EventDefinition<TType, TVersion, TData> {
  const { service } = parseSubject(type);
  return {
    type,
    version,
    source: service,
    description,
    data,
    envelope: envelopeSchemaFor(type, version, data),
  };
}
