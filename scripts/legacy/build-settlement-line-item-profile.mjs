import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../build-settlement-line-item-profile.mjs';
export * from '../build-settlement-line-item-profile.mjs';

if (isCliEntry(import.meta.url)) await runCli();
