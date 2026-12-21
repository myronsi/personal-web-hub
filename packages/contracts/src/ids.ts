import { v7 as uuidv7, validate, version } from 'uuid';

/** A new time-ordered UUID v7, used for event ids and request ids. */
export function newUuidV7(): string {
  return uuidv7();
}

export function isUuidV7(value: string): boolean {
  return validate(value) && version(value) === 7;
}
