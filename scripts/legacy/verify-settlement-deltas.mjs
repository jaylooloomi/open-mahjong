import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../verify-settlement-deltas.mjs';
export * from '../verify-settlement-deltas.mjs';

if (isCliEntry(import.meta.url)) await runCli();
