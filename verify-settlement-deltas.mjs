import { runCli } from './scripts/verify-settlement-deltas.mjs';
export * from './scripts/verify-settlement-deltas.mjs';

if (import.meta.main) await runCli();
