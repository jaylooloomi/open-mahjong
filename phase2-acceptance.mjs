import { runCli } from './scripts/phase2-acceptance.mjs';
export * from './scripts/phase2-acceptance.mjs';

if (import.meta.main) await runCli();
