import type { z } from 'zod';

export const storableText = (schema: z.ZodString) =>
  // eslint-disable-next-line no-control-regex -- NUL is the character this pattern must refuse
  schema.regex(/^[^\u0000\uD800-\uDFFF]*$/u, 'Text contains characters that cannot be stored');
