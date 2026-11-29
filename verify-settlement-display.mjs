import { runCli } from './scripts/verify-settlement-display.mjs';
export * from './scripts/verify-settlement-display.mjs';

if (import.meta.main) await runCli();
