import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/build-top-meld-profile.mjs';
export * from './scripts/build-top-meld-profile.mjs';

if (isCliEntry(import.meta.url)) await runCli();
