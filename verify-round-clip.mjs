import { runCli } from './scripts/verify-round-clip.mjs';
export * from './scripts/verify-round-clip.mjs';

if (import.meta.main) await runCli();
