import { z } from 'zod';

const SEGMENT = '[a-z][a-z0-9]*(?:_[a-z0-9]+)*';

export const SUBJECT_PATTERN = new RegExp(`^${SEGMENT}\\.${SEGMENT}\\.${SEGMENT}$`);

export const SUBJECT_FILTER_PATTERN = new RegExp(
  `^(?:${SEGMENT}|\\*)\\.(?:${SEGMENT}|\\*)\\.(?:${SEGMENT}|\\*)$`,
);

export type Subject = `${string}.${string}.${string}`;

export interface SubjectParts {
  service: string;
  entity: string;
  action: string;
}

export class InvalidSubjectError extends Error {
  constructor(value: string) {
    super(`Invalid event subject "${value}": expected <service>.<entity>.<action>`);
    this.name = 'InvalidSubjectError';
  }
}

export function isSubject(value: string): value is Subject {
  return SUBJECT_PATTERN.test(value);
}

export function parseSubject(value: string): SubjectParts {
  if (!isSubject(value)) {
    throw new InvalidSubjectError(value);
  }
  const [service = '', entity = '', action = ''] = value.split('.');
  return { service, entity, action };
}

export function formatSubject(parts: SubjectParts): Subject {
  const subject = `${parts.service}.${parts.entity}.${parts.action}`;
  if (!isSubject(subject)) {
    throw new InvalidSubjectError(subject);
  }
  return subject;
}

export function subjectMatches(filter: string, subject: string): boolean {
  if (!SUBJECT_FILTER_PATTERN.test(filter) || !isSubject(subject)) {
    return false;
  }
  const filterParts = filter.split('.');
  const subjectParts = subject.split('.');
  return filterParts.every((part, index) => part === '*' || part === subjectParts[index]);
}

export const SubjectSchema = z
  .string()
  .regex(SUBJECT_PATTERN, 'Subject must look like <service>.<entity>.<action>')
  .meta({
    description: 'Event subject <service>.<entity>.<action>',
    example: 'records.record.created',
  });
