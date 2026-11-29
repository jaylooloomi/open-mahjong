import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/evaluate-references.mjs';
export * from './scripts/evaluate-references.mjs';

if (isCliEntry(import.meta.url)) await runCli();
