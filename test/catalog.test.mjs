import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openCatalog, restoreCatalog } from '../src/phase1/catalog.mjs';
import { readSnapshotDocument } from '../src/phase1/read-snapshots.mjs';
import { buildSnapshotDocument, emptyState } from '../src/phase1/snapshot.mjs';

function imageDocument(name = 'fixture.png') {
  return buildSnapshotDocument({
    source: { kind: 'image', name, sha256: '0'.repeat(64) },
    snapshots: [{ sequence: 0, source: { timeMs: 0, frameIndex: null }, state: emptyState(), roundId: null }],
  });
}

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'open-mahjong-catalog-test-'));
  t.after(async () => {
    for (const name of await readdir(root)) await rm(join(root, name), { force: true });
    await rmdir(root);
  });
  return (name) => join(root, name);
}

test('imports and reopens valid JSON without altering the original text', async (t) => {
  const target = await workspace(t);
  const original = JSON.stringify(imageDocument('範例.png'), null, 2) + '\n';
  const catalog = openCatalog(target('catalog.sqlite'));
  let id;
  try {
    id = catalog.importJson(original);
    assert.equal(catalog.importJson(original), id);
    assert.equal(catalog.list().length, 1);
  } finally {
    catalog.close();
  }
  const reopened = openCatalog(target('catalog.sqlite'));
  try {
    assert.equal(reopened.exportJson(id), original);
    assert.deepEqual(reopened.read(id), readSnapshotDocument(original));
    const { sourceName, changedSinceImport } = reopened.list()[0];
    assert.equal(sourceName, '範例.png');
    assert.equal(changedSinceImport, false);
  } finally {
    reopened.close();
  }
});

test('invalid import and invalid correction leave a catalog entry unchanged', async (t) => {
  const target = await workspace(t);
  const catalog = openCatalog(target('catalog.sqlite'));
  const original = JSON.stringify(imageDocument());
  try {
    const id = catalog.importJson(original);
    const list = catalog.list();
    assert.throws(() => catalog.importJson('{'), SyntaxError);
    assert.throws(() => catalog.importJson(JSON.stringify({ ...imageDocument(), schemaVersion: 2 })),
      /schema version/);
    assert.throws(() => catalog.correct(id, {
      sequence: 0, path: '/seats/0/hand', value: 'invalid', reason: 'Invalid test value',
    }), /seat state/);
    assert.deepEqual(catalog.list(), list);
    assert.equal(catalog.exportJson(id), original);
  } finally {
    catalog.close();
  }
});

test('transactional corrections retain original data and revision history', async (t) => {
  const target = await workspace(t);
  const original = JSON.stringify(imageDocument());
  const catalog = openCatalog(target('catalog.sqlite'));
  const secondConnection = openCatalog(target('catalog.sqlite'));
  try {
    const id = catalog.importJson(original);
    const path = '/seats/0/hand';
    catalog.correct(id, { sequence: 0, path, value: ['E'], reason: 'First source check' });
    secondConnection.correct(id, { sequence: 0, path, value: ['S'], reason: 'Second source check' });
    assert.deepEqual(catalog.read(id).revisions, [
      { sequence: 0, path, before: null, after: ['E'], reason: 'First source check' },
      { sequence: 0, path, before: ['E'], after: ['S'], reason: 'Second source check' },
    ]);
    assert.deepEqual(readSnapshotDocument(catalog.exportJson(id)).snapshots[0].state.seats[0].hand, ['S']);
    assert.equal(catalog.exportJson(id, { original: true }), original);
    assert.equal(catalog.importJson(original), id);
    assert.equal(catalog.list()[0].changedSinceImport, true);
    assert.equal(catalog.read(id).revisions.length, 2);
  } finally {
    secondConnection.close();
    catalog.close();
  }
});

test('SQLite backup and restore keep provenance and refuse to overwrite destinations', async (t) => {
  const target = await workspace(t);
  const livePath = target('live.sqlite');
  const backupPath = target('backup.sqlite');
  const restorePath = target('restored.sqlite');
  const catalog = openCatalog(livePath);
  let id;
  let expected;
  let original;
  try {
    original = JSON.stringify(imageDocument(), null, 2);
    id = catalog.importJson(original);
    catalog.correct(id, { sequence: 0, path: '/seats/0/hand', value: ['S'], reason: 'Source check' });
    expected = catalog.read(id);
    assert.equal(await catalog.backupTo(backupPath), backupPath);
    const before = await readFile(backupPath);
    catalog.importJson(JSON.stringify(imageDocument('newer.png')));
    await assert.rejects(catalog.backupTo(backupPath), { code: 'EEXIST' });
    assert.deepEqual(await readFile(backupPath), before);
    await writeFile(restorePath, 'untouched');
    await assert.rejects(restoreCatalog(backupPath, restorePath), { code: 'EEXIST' });
    assert.equal(await readFile(restorePath, 'utf8'), 'untouched');
    await rm(restorePath);
  } finally {
    catalog.close();
  }
  assert.equal(await restoreCatalog(backupPath, restorePath), restorePath);
  const restored = openCatalog(restorePath);
  try {
    assert.deepEqual(restored.read(id), expected);
    assert.equal(restored.exportJson(id, { original: true }), original);
    assert.equal(restored.list().length, 1);
    assert.equal(restored.delete(id), true);
    assert.equal(restored.delete(id), false);
    assert.throws(() => restored.read(id), /not found/);
  } finally {
    restored.close();
  }
  const live = openCatalog(livePath);
  try {
    assert.deepEqual(live.read(id), expected);
    assert.equal(live.list().length, 2);
  } finally {
    live.close();
  }
});

test('rejects an unrelated database without changing its table or restoring it', async (t) => {
  const target = await workspace(t);
  const unrelated = target('different.sqlite');
  const destination = target('new.sqlite');
  const db = new DatabaseSync(unrelated);
  try {
    db.exec('CREATE TABLE notes (body TEXT); INSERT INTO notes VALUES (\'existing\');');
    assert.throws(() => openCatalog(unrelated), /already contains unrelated data/);
    await assert.rejects(restoreCatalog(unrelated, destination), /catalog format/);
    assert.equal(db.prepare('SELECT body FROM notes').get().body, 'existing');
    await assert.rejects(readFile(destination), { code: 'ENOENT' });
  } finally {
    db.close();
  }
});

test('ten synthetic image and video teaching records remain identical after reopening', async (t) => {
  const target = await workspace(t);
  const input = Array.from({ length: 10 }, (_, index) => {
    const name = '合成教材-' + (index + 1);
    const state = emptyState();
    state.countdownSeconds = index % 6;
    if (index < 5) {
      const document = imageDocument(name + '.png');
      document.snapshots[0].state = state;
      return JSON.stringify(document, null, 2);
    }
    const source = { kind: 'video', name: name + '.mp4', sha256: index.toString(16).repeat(64) };
    const start = { timeMs: 0, frameIndex: 0 };
    const end = { timeMs: 2500 + index, frameIndex: 10 + index };
    const outcome = index % 2 ? 'win' : 'draw';
    return JSON.stringify(buildSnapshotDocument({
      source,
      snapshots: [
        { sequence: 0, source: start, state, roundId: 'round-1' },
        { sequence: 1, source: end, state: emptyState(), roundId: 'round-1', signals: { roundResult: outcome } },
      ],
      rounds: [{ id: 'round-1', start, end, outcome, status: 'complete', firstSnapshot: 0, lastSnapshot: 1 }],
    }));
  });
  const catalog = openCatalog(target('ten.sqlite'));
  let ids;
  try {
    ids = input.map(text => catalog.importJson(text));
  } finally {
    catalog.close();
  }
  const reopened = openCatalog(target('ten.sqlite'));
  try {
    assert.equal(new Set(ids).size, 10);
    assert.equal(reopened.list().length, 10);
    for (const [index, id] of ids.entries()) {
      assert.equal(reopened.exportJson(id, { original: true }), input[index]);
      assert.deepEqual(reopened.read(id), readSnapshotDocument(input[index]));
    }
  } finally {
    reopened.close();
  }
});