import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../teach.mjs';
export * from '../teach.mjs';

if (isCliEntry(import.meta.url)) await runCli();
