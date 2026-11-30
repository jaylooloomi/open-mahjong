import { open } from 'node:fs/promises';

export async function openWindowsEventJournal(path) {
  const file = await open(path, 'wx');
  let queue = Promise.resolve();
  let closing;
  return {
    async record(entries, { durable = false } = {}) {
      if (closing) throw new Error('The Windows event journal is closed.');
      const lines = entries.map(entry => JSON.stringify(entry)).join('\n') + '\n';
      const written = queue.then(async () => {
        await file.appendFile(lines, 'utf8');
        if (durable) await file.sync();
      });
      queue = written.catch(() => {});
      await written;
    },
    close() {
      return closing ??= queue.then(() => file.close());
    },
  };
}
