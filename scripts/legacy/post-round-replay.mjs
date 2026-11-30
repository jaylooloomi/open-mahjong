import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../post-round-replay.mjs';
export * from '../post-round-replay.mjs';

if (isCliEntry(import.meta.url)) await runCli();
