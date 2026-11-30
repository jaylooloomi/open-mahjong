import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../audit-rounds.mjs';
export * from '../audit-rounds.mjs';

if (isCliEntry(import.meta.url)) await runCli();
