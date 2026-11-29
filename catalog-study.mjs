import { runCli } from './scripts/catalog-study.mjs';
export * from './scripts/catalog-study.mjs';

if (import.meta.main) await runCli();
