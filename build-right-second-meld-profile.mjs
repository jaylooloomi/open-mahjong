import { runCli } from './scripts/build-right-second-meld-profile.mjs';
export * from './scripts/build-right-second-meld-profile.mjs';

if (import.meta.main) await runCli();
