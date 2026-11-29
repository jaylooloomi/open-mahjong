import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/verify-side-faces.mjs';
export * from './scripts/verify-side-faces.mjs';

if (isCliEntry(import.meta.url)) await runCli();
