import {createFusionRunner} from './workspace-multiview.mjs?v=perf1';

const runner = createFusionRunner((snapshot,epoch) => self.postMessage({snapshot,epoch}));
self.onmessage = event => runner.handle(event.data);
