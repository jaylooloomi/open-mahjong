import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../deliver-round-clip.mjs';
export * from '../deliver-round-clip.mjs';

if (isCliEntry(import.meta.url)) await runCli();
