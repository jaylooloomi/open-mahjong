import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../phase2-acceptance.mjs';
export * from '../phase2-acceptance.mjs';

if (isCliEntry(import.meta.url)) await runCli();
