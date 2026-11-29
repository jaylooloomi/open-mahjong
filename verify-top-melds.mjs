import { runCli } from './scripts/verify-top-melds.mjs';
export * from './scripts/verify-top-melds.mjs';

if (import.meta.main) await runCli();
