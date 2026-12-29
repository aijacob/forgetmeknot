// A helper thread for rerank.js. It sleeps until there is something to read and never sees more than word numbers.
import { workerData } from 'node:worker_threads';
import { reader } from './rerank.js';

const run = reader(workerData, workerData.slot);
const ctl = new Int32Array(workerData.memory.buffer, workerData.at.ctl, 4);
for (;;) { const seen = Atomics.load(ctl, 2); run(); Atomics.wait(ctl, 2, seen); }
