import { runCli } from './scripts/verify-right-second-meld.mjs';
export * from './scripts/verify-right-second-meld.mjs';

if (import.meta.main) await runCli();
