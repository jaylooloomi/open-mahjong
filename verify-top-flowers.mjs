import { runCli } from './scripts/verify-top-flowers.mjs';
export * from './scripts/verify-top-flowers.mjs';

if (import.meta.main) await runCli();
