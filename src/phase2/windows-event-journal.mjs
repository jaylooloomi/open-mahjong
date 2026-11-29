import { open } from 'node:fs/promises';

export async function openWindowsEventJournal(path) {
  const file = await open(path, 'wx');
  return {
    async record(entries, { durable = false } = {}) {
      await file.appendFile(entries.map(entry => JSON.stringify(entry)).join('\n') + '\n', 'utf8');
      if (durable) await file.sync();
    },
    close: () => file.close(),
  };
}
