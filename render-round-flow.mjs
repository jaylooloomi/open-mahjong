import { runCli } from './scripts/render-round-flow.mjs';
export * from './scripts/render-round-flow.mjs';

if (import.meta.main) await runCli();
