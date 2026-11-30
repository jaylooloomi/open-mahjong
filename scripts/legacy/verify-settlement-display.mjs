import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../verify-settlement-display.mjs';
export * from '../verify-settlement-display.mjs';

if (isCliEntry(import.meta.url)) await runCli();
