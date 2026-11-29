import { runCli } from './scripts/build-settlement-delta-profile.mjs';
export * from './scripts/build-settlement-delta-profile.mjs';

if (import.meta.main) await runCli();
