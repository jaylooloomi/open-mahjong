import { runCli } from './scripts/build-settlement-role-profile.mjs';
export * from './scripts/build-settlement-role-profile.mjs';

if (import.meta.main) await runCli();
