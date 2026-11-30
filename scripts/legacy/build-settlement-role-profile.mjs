import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../build-settlement-role-profile.mjs';
export * from '../build-settlement-role-profile.mjs';

if (isCliEntry(import.meta.url)) await runCli();
