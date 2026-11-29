import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/build-settlement-delta-profile.mjs';
export * from './scripts/build-settlement-delta-profile.mjs';

if (isCliEntry(import.meta.url)) await runCli();
