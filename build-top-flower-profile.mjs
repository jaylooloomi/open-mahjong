import { runCli } from './scripts/build-top-flower-profile.mjs';
export * from './scripts/build-top-flower-profile.mjs';

if (import.meta.main) await runCli();
