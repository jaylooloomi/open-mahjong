import { runCli } from './scripts/post-round-replay.mjs';
export * from './scripts/post-round-replay.mjs';

if (import.meta.main) await runCli();
