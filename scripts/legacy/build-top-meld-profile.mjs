import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../build-top-meld-profile.mjs';
export * from '../build-top-meld-profile.mjs';

if (isCliEntry(import.meta.url)) await runCli();
