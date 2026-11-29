import { runCli } from './scripts/export-round-events.mjs';
export * from './scripts/export-round-events.mjs';

if (import.meta.main) await runCli();
