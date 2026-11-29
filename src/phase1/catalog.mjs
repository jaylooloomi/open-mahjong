import { createHash } from 'node:crypto';
import { link, mkdtemp, rm, rmdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { readSnapshotDocument } from './read-snapshots.mjs';
import { applyCorrection } from './snapshot.mjs';

const APPLICATION_ID = 0x4d4a5343;
const CATALOG_VERSION = 1;

function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

function checkCatalog(db) {
  const { application_id: applicationId } = db.prepare('PRAGMA application_id').get();
  const { user_version: version } = db.prepare('PRAGMA user_version').get();
  if (applicationId !== APPLICATION_ID || version !== CATALOG_VERSION) {
    throw new Error('Unsupported Open Mahjong catalog format.');
  }
}

function initializeCatalog(db) {
  const header = db.prepare('PRAGMA application_id');
  if (header.get().application_id === 0) {
    transaction(db, () => {
      if (header.get().application_id !== 0) return;
      const { user_version: version } = db.prepare('PRAGMA user_version').get();
      const existingObject = db.prepare(
        "SELECT name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' LIMIT 1",
      ).get();
      if (version !== 0 || existingObject) {
        throw new Error('Refusing to initialize a database that already contains unrelated data.');
      }
      db.exec(`
        CREATE TABLE documents (
          id TEXT PRIMARY KEY,
          source_kind TEXT NOT NULL,
          source_name TEXT NOT NULL,
          source_sha256 TEXT NOT NULL,
          imported_at TEXT NOT NULL,
          original_json TEXT NOT NULL,
          current_json TEXT
        ) STRICT;
        CREATE TRIGGER preserve_original
        BEFORE UPDATE OF id, source_kind, source_name, source_sha256, imported_at, original_json
        ON documents
        BEGIN
          SELECT RAISE(ABORT, 'Original catalog entry is immutable');
        END;
        PRAGMA application_id = ${APPLICATION_ID};
        PRAGMA user_version = ${CATALOG_VERSION};
      `);
    });
  }
  checkCatalog(db);
}

function connect(file, readOnly) {
  const db = new DatabaseSync(file, { readOnly });
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    if (readOnly) checkCatalog(db);
    else initializeCatalog(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function checkIntegrity(db) {
  const result = db.prepare('PRAGMA quick_check').all();
  if (result.length !== 1 || result[0].quick_check !== 'ok') {
    throw new Error('SQLite catalog failed its integrity check.');
  }
}

async function copyCatalog(source, destination) {
  const target = resolve(destination);
  const stagingFolder = await mkdtemp(join(dirname(target), '.open-mahjong-copy-'));
  const stagedFile = join(stagingFolder, 'catalog.sqlite');
  try {
    const sourceDb = connect(source, true);
    try {
      await backup(sourceDb, stagedFile);
    } finally {
      sourceDb.close();
    }
    const stagedDb = connect(stagedFile, true);
    try {
      checkIntegrity(stagedDb);
    } finally {
      stagedDb.close();
    }
    // Publishing through a hard link on the same volume is atomic and refuses existing paths.
    await link(stagedFile, target);
    return target;
  } finally {
    for (const file of [stagedFile, stagedFile + '-journal', stagedFile + '-wal', stagedFile + '-shm']) {
      await rm(file, { force: true });
    }
    await rmdir(stagingFolder);
  }
}

class SnapshotCatalog {
  #db;
  #file;

  constructor(file, { readOnly = false } = {}) {
    this.#file = resolve(file);
    this.#db = connect(this.#file, readOnly);
  }

  #document(id) {
    const row = this.#db.prepare(
      'SELECT original_json AS original, current_json AS current FROM documents WHERE id = ?',
    ).get(id);
    if (!row) throw new Error('Catalog entry not found: ' + id);
    return row;
  }

  importJson(jsonText) {
    if (typeof jsonText !== 'string') throw new Error('Import requires snapshot JSON text.');
    if (Buffer.from(jsonText, 'utf8').toString('utf8') !== jsonText) {
      throw new Error('Import requires valid UTF-8 text.');
    }
    const { source } = readSnapshotDocument(jsonText);
    const id = createHash('sha256').update(jsonText, 'utf8').digest('hex');
    this.#db.prepare(`
      INSERT INTO documents (id, source_kind, source_name, source_sha256, imported_at, original_json)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `).run(id, source.kind, source.name, source.sha256, new Date().toISOString(), jsonText);
    return id;
  }

  list() {
    return this.#db.prepare(`
      SELECT id, source_kind AS sourceKind, source_name AS sourceName,
        source_sha256 AS sourceSha256, imported_at AS importedAt,
        current_json IS NOT NULL AS changedSinceImport
      FROM documents ORDER BY imported_at, id
    `).all().map(row => ({ ...row, changedSinceImport: Boolean(row.changedSinceImport) }));
  }

  exportJson(id, { original = false } = {}) {
    const entry = this.#document(id);
    const json = original ? entry.original : entry.current ?? entry.original;
    readSnapshotDocument(json);
    return json;
  }

  read(id, { original = false } = {}) {
    const entry = this.#document(id);
    return readSnapshotDocument(original ? entry.original : entry.current ?? entry.original);
  }

  correct(id, correction) {
    return transaction(this.#db, () => {
      const current = this.read(id);
      const updatedJson = JSON.stringify(applyCorrection(current, correction));
      const validated = readSnapshotDocument(updatedJson);
      this.#db.prepare('UPDATE documents SET current_json = ? WHERE id = ?').run(updatedJson, id);
      return validated;
    });
  }

  delete(id) {
    return this.#db.prepare('DELETE FROM documents WHERE id = ?').run(id).changes === 1;
  }

  backupTo(destination) {
    if (!this.#db.isOpen) throw new Error('Catalog is closed.');
    return copyCatalog(this.#file, destination);
  }

  close() {
    this.#db.close();
  }
}

export function openCatalog(path, options) {
  return new SnapshotCatalog(path, options);
}

export function restoreCatalog(backupPath, destination) {
  return copyCatalog(resolve(backupPath), destination);
}
