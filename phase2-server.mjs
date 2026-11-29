import { runCli } from './src/phase2/phase2-server.mjs';
export * from './src/phase2/phase2-server.mjs';

if (import.meta.main) await runCli();
