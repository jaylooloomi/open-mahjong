import { parentPort } from 'node:worker_threads';
import { recognizeFrame } from './vision.mjs';

parentPort.on('message', async ({ id, frame, source }) => {
  try {
    const observation = await recognizeFrame({ ...frame, rgb: frame.data, source });
    parentPort.postMessage({ id, observation });
  } catch (error) {
    parentPort.postMessage({ id, error: error.message });
  }
});
