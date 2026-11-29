import { runCli } from './scripts/audit-rounds.mjs';
export * from './scripts/audit-rounds.mjs';

if (import.meta.main) await runCli();
