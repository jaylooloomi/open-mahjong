import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../evaluate-references.mjs';
export * from '../evaluate-references.mjs';

if (isCliEntry(import.meta.url)) await runCli();
