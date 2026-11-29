import { runCli } from './scripts/build-top-meld-profile.mjs';
export * from './scripts/build-top-meld-profile.mjs';

if (import.meta.main) await runCli();
