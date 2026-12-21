import { fieldErrorsFromZod, PROBLEM_TYPES } from '@hub/contracts';
import type { PipeTransform } from '@nestjs/common';
import type { z } from 'zod';
import { ProblemError } from '../problem/problem-error.js';

/**
 * Validates a body, query or param with a zod schema from contracts:
 * `@Body(new ZodValidationPipe(CreateNoteSchema)) body: CreateNote`.
 */
export class ZodValidationPipe<T extends z.ZodType> implements PipeTransform<unknown, z.output<T>> {
  constructor(private readonly schema: T) {}

  transform(value: unknown): z.output<T> {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw new ProblemError(400, {
        type: PROBLEM_TYPES.validation,
        detail: 'The request is not valid',
        errors: fieldErrorsFromZod(result.error),
      });
    }
    return result.data;
  }
}
