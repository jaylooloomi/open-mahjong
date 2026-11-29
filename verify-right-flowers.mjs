import { runCli } from './scripts/verify-right-flowers.mjs';
export * from './scripts/verify-right-flowers.mjs';

if (import.meta.main) await runCli();
