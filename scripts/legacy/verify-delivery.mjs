import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../verify-delivery.mjs';
export * from '../verify-delivery.mjs';

if (isCliEntry(import.meta.url)) await runCli();
