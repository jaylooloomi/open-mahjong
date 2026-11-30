import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../refine-video.mjs';
export * from '../refine-video.mjs';

if (isCliEntry(import.meta.url)) await runCli();
