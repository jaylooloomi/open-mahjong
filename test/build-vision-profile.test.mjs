import assert from 'node:assert/strict';
import test from 'node:test';
import { buildVisionProfile } from '../scripts/build-vision-profile.mjs';

const reference = process.env.OPEN_MAHJONG_PHASE2_PROFILE_SOURCE;

function inkCounts(signature) {
  const counts = [0, 0, 0, 0];
  for (const value of Buffer.from(signature, 'base64')) counts[value]++;
  return counts;
}

test('fresh visual calibration keeps the red dragon distinct from the green six of bamboo', { skip: !reference }, async () => {
  const { tiles } = await buildVisionProfile(reference);
  const templates = face => tiles.filter(([label]) => label === face).map(([, signature]) => inkCounts(signature));
  const dragons = templates('C');
  const bamboos = templates('6s');
  assert.ok(dragons.length > 1 && bamboos.length > 1);
  assert.ok(dragons.every(([, , red, green]) => red > green));
  assert.ok(bamboos.some(([, , red, green]) => green > 0 && red === 0));
});
