import { z } from 'zod';

/** Global id of any Hub object: `service:type:id`, e.g. `records:goal:45`. */
export type GlobalId = `${string}:${string}:${string}`;

export interface GlobalIdParts {
  service: string;
  type: string;
  id: string;
}

export const GLOBAL_ID_PATTERN =
  /^([a-z][a-z0-9]*(?:-[a-z0-9]+)*):([a-z][a-z0-9]*(?:_[a-z0-9]+)*):([A-Za-z0-9][A-Za-z0-9_-]{0,127})$/;

export class InvalidGlobalIdError extends Error {
  constructor(value: string) {
    super(`Invalid global id "${value}": expected service:type:id, e.g. records:goal:45`);
    this.name = 'InvalidGlobalIdError';
  }
}

export function isGlobalId(value: string): value is GlobalId {
  return GLOBAL_ID_PATTERN.test(value);
}

export function safeParseGlobalId(value: string): GlobalIdParts | undefined {
  const match = GLOBAL_ID_PATTERN.exec(value);
  if (!match) {
    return undefined;
  }
  const [, service = '', type = '', id = ''] = match;
  return { service, type, id };
}

export function parseGlobalId(value: string): GlobalIdParts {
  const parts = safeParseGlobalId(value);
  if (!parts) {
    throw new InvalidGlobalIdError(value);
  }
  return parts;
}

export function formatGlobalId(parts: GlobalIdParts): GlobalId {
  const value = `${parts.service}:${parts.type}:${parts.id}`;
  if (!isGlobalId(value)) {
    throw new InvalidGlobalIdError(value);
  }
  return value;
}

export const GlobalIdSchema = z
  .string()
  .regex(GLOBAL_ID_PATTERN, 'Global id must look like service:type:id')
  .meta({
    id: 'GlobalId',
    description: 'Global id of a Hub object: service:type:id',
    example: 'records:goal:45',
  }) as unknown as z.ZodType<GlobalId, string>;
