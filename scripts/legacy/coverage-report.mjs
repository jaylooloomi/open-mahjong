import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../coverage-report.mjs';
export * from '../coverage-report.mjs';

if (isCliEntry(import.meta.url)) await runCli();
