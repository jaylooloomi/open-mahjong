import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../render-round-flow.mjs';
export * from '../render-round-flow.mjs';

if (isCliEntry(import.meta.url)) await runCli();
