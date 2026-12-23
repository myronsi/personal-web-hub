import { stripVTControlCharacters } from 'node:util';

const TASK_OUTPUT_LINE = /^\S+:\S+: /;
const TURBO_STARTUP_FAILURES = [
  /^\s*[x×] Unable to find package manager binary\b.*/,
  /^(?:Error: )?spawn(?:Sync)? \S*turbo(?:\.exe)?\S* (?:EPERM|EACCES|UNKNOWN)\b/,
];

export function turboStartupFailure(output) {
  for (const line of stripVTControlCharacters(output).split(/\r?\n/)) {
    if (TASK_OUTPUT_LINE.test(line)) {
      return undefined;
    }
    for (const pattern of TURBO_STARTUP_FAILURES) {
      const match = line.match(pattern);
      if (match) {
        return match[0].trim();
      }
    }
  }
  return undefined;
}
