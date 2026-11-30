import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { localProfileInput, localProfileOutput, visionProfileFiles } from '../src/shared/local-vision-profiles.mjs';

test('every moved profile prefers its new output, but can read the old checkout when needed', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'open-mahjong-local-profiles-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const root = pathToFileURL(directory + sep);

  for (const file of Object.values(visionProfileFiles)) {
    const legacy = new URL(file, root);
    const current = localProfileOutput(file, root);
    assert.deepEqual(current, new URL(`.tmp/profiles/${file}`, root));
    assert.deepEqual(localProfileInput(file, root), current);

    await writeFile(legacy, 'legacy profile');
    assert.deepEqual(localProfileInput(file, root), legacy);
    assert.equal(await readFile(localProfileInput(file, root), 'utf8'), 'legacy profile');
    await mkdir(new URL('./', current), { recursive: true });
    await writeFile(current, 'preferred profile');
    assert.deepEqual(localProfileInput(file, root), current);
    assert.equal(await readFile(localProfileInput(file, root), 'utf8'), 'preferred profile');
    assert.equal(await readFile(legacy, 'utf8'), 'legacy profile');
  }

  assert.throws(() => localProfileOutput('../wrong.json', root), /Unknown local vision profile/);
});
