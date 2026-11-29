import { runCli } from './scripts/verify-settlement-roles.mjs';
export * from './scripts/verify-settlement-roles.mjs';

if (import.meta.main) await runCli();
