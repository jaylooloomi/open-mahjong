import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/build-vision-profile.mjs';
export * from './scripts/build-vision-profile.mjs';

if (isCliEntry(import.meta.url)) await runCli();
