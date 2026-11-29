import { runCli } from './scripts/deliver-round-clip.mjs';
export * from './scripts/deliver-round-clip.mjs';

if (import.meta.main) await runCli();
