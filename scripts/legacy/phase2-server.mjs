import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../../src/phase2/phase2-server.mjs';
export * from '../../src/phase2/phase2-server.mjs';

if (isCliEntry(import.meta.url)) await runCli();
