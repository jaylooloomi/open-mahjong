import { Worker } from 'node:worker_threads';

function classifier() {
  const worker = new Worker(new URL('./vision-worker.mjs', import.meta.url));
  const pending = new Map();
  let workerError;
  worker.on('message', ({ id, observation, error }) => {
    const settle = pending.get(id);
    pending.delete(id);
    settle?.(error ? { error: new Error(error) } : { observation });
  });
  function fail(error) {
    workerError = error;
    for (const settle of pending.values()) settle({ error });
    pending.clear();
  }
  worker.on('error', fail);
  worker.on('exit', code => fail(new Error('Vision worker exited with code ' + code + '.')));
  return {
    process(id, frame, source) {
      return new Promise(settle => {
        if (workerError) {
          settle({ error: workerError });
          return;
        }
        pending.set(id, settle);
        try {
          const { data } = frame;
          const owned = data.byteOffset === 0 && data.buffer.byteLength === data.byteLength && data.byteLength > 8192
            ? data : Uint8Array.from(data);
          worker.postMessage({ id, frame: { ...frame, data: owned }, source }, [owned.buffer]);
        } catch (error) {
          pending.delete(id);
          settle({ error });
        }
      });
    },
    close: () => worker.terminate(),
  };
}

export async function* recognizeInOrder(frames, jobs) {
  const workers = Array.from({ length: jobs }, classifier);
  const queue = [];
  let id = 0;

  async function take() {
    const { source, response } = queue.shift();
    const { error, observation } = await response;
    if (error) throw error;
    return { source, observation };
  }

  try {
    for await (const frame of frames) {
      const source = { timeMs: frame.timeMs, frameIndex: frame.frameIndex };
      const worker = workers[id % workers.length];
      queue.push({ source, response: worker.process(id++, frame, source) });
      if (queue.length >= workers.length * 2) yield await take();
    }
    while (queue.length > 0) yield await take();
  } finally {
    await Promise.allSettled(workers.map(worker => worker.close()));
  }
}
