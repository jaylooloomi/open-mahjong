import { runCli } from './scripts/refine-video.mjs';
export * from './scripts/refine-video.mjs';

if (import.meta.main) await runCli();
