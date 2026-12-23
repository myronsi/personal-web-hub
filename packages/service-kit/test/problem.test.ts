import { BadRequestException, HttpException, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ProblemError, toProblem, ZodValidationPipe } from '../src/index.js';

describe('toProblem', () => {
  it('keeps ProblemError as is', () => {
    expect(toProblem(ProblemError.notFound('No record 7')).problem).toEqual({
      type: 'urn:hub:problem:not-found',
      title: 'Not Found',
      status: 404,
      detail: 'No record 7',
    });
  });

  it('maps Nest HTTP exceptions', () => {
    expect(toProblem(new NotFoundException('Cannot GET /x')).problem).toMatchObject({
      status: 404,
      detail: 'Cannot GET /x',
    });
    expect(
      toProblem(new BadRequestException(['a must be set', 'b must be set'])).problem.detail,
    ).toBe('a must be set; b must be set');
  });

  it('hides details of server errors and unknown errors', () => {
    const http = toProblem(new HttpException('database password is wrong', 503));
    expect(http.unexpected).toBe(true);
    expect(JSON.stringify(http.problem)).not.toContain('password');
    const unknown = toProblem(new Error('SELECT * FROM secrets failed'));
    expect(unknown.problem).toEqual({
      type: 'urn:hub:problem:internal',
      title: 'Internal Server Error',
      status: 500,
    });
  });

  it('hides internal zod errors as 500: only ZodValidationPipe answers 400', () => {
    const result = z.object({ recordId: z.string() }).safeParse({});
    expect(result.success).toBe(false);
    if (!result.success) {
      const { problem, unexpected } = toProblem(result.error);
      expect(unexpected).toBe(true);
      expect(problem).toEqual({
        type: 'urn:hub:problem:internal',
        title: 'Internal Server Error',
        status: 500,
      });
    }
  });
});

describe('ZodValidationPipe', () => {
  const pipe = new ZodValidationPipe(z.strictObject({ title: z.string().min(1) }));
  it('returns parsed data', () => {
    expect(pipe.transform({ title: 'x' })).toEqual({ title: 'x' });
  });
  it('throws a 400 problem listing the fields', () => {
    try {
      pipe.transform({ title: '', extra: 1 });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ProblemError);
      expect((error as ProblemError).problem.errors?.length).toBe(2);
    }
  });
});
