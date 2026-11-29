import { runCli } from './scripts/verify-study-browser.mjs';
export * from './scripts/verify-study-browser.mjs';

if (import.meta.main) await runCli();
