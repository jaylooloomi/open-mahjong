import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../build-right-second-meld-profile.mjs';
export * from '../build-right-second-meld-profile.mjs';

if (isCliEntry(import.meta.url)) await runCli();
