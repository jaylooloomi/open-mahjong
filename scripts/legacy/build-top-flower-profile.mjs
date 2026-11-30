import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../build-top-flower-profile.mjs';
export * from '../build-top-flower-profile.mjs';

if (isCliEntry(import.meta.url)) await runCli();
