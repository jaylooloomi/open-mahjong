import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../verify-settlement-line-items.mjs';
export * from '../verify-settlement-line-items.mjs';

if (isCliEntry(import.meta.url)) await runCli();
