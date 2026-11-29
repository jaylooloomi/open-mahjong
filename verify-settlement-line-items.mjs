import { runCli } from './scripts/verify-settlement-line-items.mjs';
export * from './scripts/verify-settlement-line-items.mjs';

if (import.meta.main) await runCli();
