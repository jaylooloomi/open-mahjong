import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const sessionPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const eventTypePattern = /^[a-z][a-z.-]{0,50}$/;

export async function readLocalJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 65536) throw new Error('Request is too large.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function createTableJournal(directory) {
  let pending = Promise.resolve();
  const latest = new Map();
  async function append(rows) {
    const session = rows?.[0]?.session;
    if (!Array.isArray(rows) || !rows.length || rows.length > 60 || !sessionPattern.test(session) ||
        rows.some((row, i) => row.session !== session || !Number.isSafeInteger(row.seq) || row.seq < 1 ||
          (i > 0 && row.seq !== rows[i - 1].seq + 1) || typeof row.type !== 'string' ||
          !eventTypePattern.test(row.type) || !Number.isFinite(Date.parse(row.at)))) {
      throw new Error('Invalid table journal batch.');
    }
    const file = join(directory, session + '.ndjson');
    if (!latest.has(session)) {
      await mkdir(directory, { recursive: true });
      const previous = await readFile(file, 'utf8').catch(error => {
        if (error.code === 'ENOENT') return '';
        throw error;
      });
      latest.set(session, previous.trim() ? JSON.parse(previous.trimEnd().split('\n').at(-1)).seq : 0);
    }
    const fresh = rows.filter(row => row.seq > latest.get(session));
    if (!fresh.length) return;
    const expected = latest.get(session) + 1;
    if (fresh[0].seq !== expected) {
      throw new Error(`Journal sequence gap: expected ${expected}, received ${fresh[0].seq}.`);
    }
    await appendFile(file, fresh.map(row => JSON.stringify(row)).join('\n') + '\n', 'utf8');
    latest.set(session, fresh.at(-1).seq);
  }
  return rows => {
    const writing = pending.then(() => append(rows));
    pending = writing.catch(() => {});
    return writing;
  };
}
