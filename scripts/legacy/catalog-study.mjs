import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../catalog-study.mjs';
export * from '../catalog-study.mjs';

if (isCliEntry(import.meta.url)) await runCli();
