import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../verify-left-flowers.mjs';
export * from '../verify-left-flowers.mjs';

if (isCliEntry(import.meta.url)) await runCli();
