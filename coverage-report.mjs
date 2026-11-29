import { runCli } from './scripts/coverage-report.mjs';
export * from './scripts/coverage-report.mjs';

if (import.meta.main) await runCli();
