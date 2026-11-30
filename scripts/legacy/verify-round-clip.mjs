import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../verify-round-clip.mjs';
export * from '../verify-round-clip.mjs';

if (isCliEntry(import.meta.url)) await runCli();
