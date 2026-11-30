import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../compare-exports.mjs';
export * from '../compare-exports.mjs';

if (isCliEntry(import.meta.url)) await runCli();
