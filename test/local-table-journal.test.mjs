import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTableJournal } from '../scripts/local-table-journal.mjs';

test('retry, concurrent page exit and service restart preserve one log entry per sequence', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'majiang-log-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const session = 'f2b9367e-1851-4efa-b75b-c5f4d5532601';
  const row = seq => ({ session, seq, at: new Date().toISOString(), type: 'claim.responses' });
  const append = createTableJournal(directory);
  await Promise.all([append([row(1),row(2)]), append([row(2),row(3)])]);
  const restarted = createTableJournal(directory);
  await restarted([row(3),row(4)]);
  assert.deepEqual((await readFile(join(directory, session + '.ndjson'), 'utf8')).trim().split('\n').map(line => JSON.parse(line).seq), [1,2,3,4]);
  await assert.rejects(append([{ ...row(5), session: '../outside' }]));
  await assert.rejects(append([row(5),row(7)]));
  await assert.rejects(restarted([row(6)]), /expected 5, received 6/);
  await restarted([{ ...row(5), type: 'bot.claim.win-check' }, row(6)]);
  assert.deepEqual((await readFile(join(directory, session + '.ndjson'), 'utf8')).trim().split('\n').map(line => JSON.parse(line).seq), [1,2,3,4,5,6]);
});
