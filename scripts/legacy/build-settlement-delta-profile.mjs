import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../build-settlement-delta-profile.mjs';
export * from '../build-settlement-delta-profile.mjs';

if (isCliEntry(import.meta.url)) await runCli();
