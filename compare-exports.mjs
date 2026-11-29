import { runCli } from './scripts/compare-exports.mjs';
export * from './scripts/compare-exports.mjs';

if (import.meta.main) await runCli();
