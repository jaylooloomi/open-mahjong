import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../verify-settlement-roles.mjs';
export * from '../verify-settlement-roles.mjs';

if (isCliEntry(import.meta.url)) await runCli();
