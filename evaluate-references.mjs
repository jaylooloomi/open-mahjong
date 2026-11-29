import { runCli } from './scripts/evaluate-references.mjs';
export * from './scripts/evaluate-references.mjs';

if (import.meta.main) await runCli();
