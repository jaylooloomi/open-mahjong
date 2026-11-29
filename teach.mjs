import { runCli } from './scripts/teach.mjs';
export * from './scripts/teach.mjs';

if (import.meta.main) await runCli();
