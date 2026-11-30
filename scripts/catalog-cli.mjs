import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { openCatalog, restoreCatalog } from '../src/phase1/catalog.mjs';

const { positionals: [database, command, first, second], values } = parseArgs({
  allowPositionals: true,
  options: { original: { type: 'boolean' } },
});

function required(value, label) {
  if (!value) throw new Error('Missing ' + label + '.');
  return value;
}

async function main() {
  if (!database || !['import', 'list', 'export', 'correct', 'delete', 'backup', 'restore'].includes(command)) {
    throw new Error('Usage: node scripts/catalog-cli.mjs <database> <import|list|export|correct|delete|backup|restore> [arguments]');
  }
  if (command === 'restore') {
    await mkdir(dirname(database), { recursive: true });
    console.log(await restoreCatalog(required(first, 'backup path'), database));
    return;
  }
  if (command === 'import') await mkdir(dirname(database), { recursive: true });
  const catalog = openCatalog(database, { readOnly: ['list', 'export', 'backup'].includes(command) });
  try {
    if (command === 'list') console.log(JSON.stringify(catalog.list()));
    else if (command === 'import') console.log(catalog.importJson(await readFile(required(first, 'snapshot file'), 'utf8')));
    else if (command === 'export') {
      const output = required(second, 'output path');
      const json = catalog.exportJson(required(first, 'document ID'), { original: values.original });
      await mkdir(dirname(output), { recursive: true });
      await writeFile(output, json, { flag: 'wx' });
    } else if (command === 'correct') {
      const correction = JSON.parse(await readFile(required(second, 'correction JSON'), 'utf8'));
      const document = catalog.correct(required(first, 'document ID'), correction);
      console.log(JSON.stringify({ revisions: document.revisions.length }));
    } else if (command === 'backup') console.log(await catalog.backupTo(required(first, 'backup path')));
    else if (!catalog.delete(required(first, 'document ID'))) throw new Error('Catalog record not found.');
  } finally {
    catalog.close();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
