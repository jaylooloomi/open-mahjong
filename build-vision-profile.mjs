import { runCli } from './scripts/build-vision-profile.mjs';
export * from './scripts/build-vision-profile.mjs';

if (import.meta.main) await runCli();
