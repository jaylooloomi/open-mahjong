import { runCli } from './scripts/verify-delivery.mjs';
export * from './scripts/verify-delivery.mjs';

if (import.meta.main) await runCli();
