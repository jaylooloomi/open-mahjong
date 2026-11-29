import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/build-right-second-meld-profile.mjs';
export * from './scripts/build-right-second-meld-profile.mjs';

if (isCliEntry(import.meta.url)) await runCli();
