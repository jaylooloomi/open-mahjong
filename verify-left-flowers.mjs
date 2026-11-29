import { runCli } from './scripts/verify-left-flowers.mjs';
export * from './scripts/verify-left-flowers.mjs';

if (import.meta.main) await runCli();
