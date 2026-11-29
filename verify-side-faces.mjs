import { runCli } from './scripts/verify-side-faces.mjs';
export * from './scripts/verify-side-faces.mjs';

if (import.meta.main) await runCli();
