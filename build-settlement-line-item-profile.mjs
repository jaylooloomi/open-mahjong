import { runCli } from './scripts/build-settlement-line-item-profile.mjs';
export * from './scripts/build-settlement-line-item-profile.mjs';

if (import.meta.main) await runCli();
