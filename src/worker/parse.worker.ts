import { makeJob, type Context } from '../core/work.ts';
import type { Incoming, Template } from '../core/types.ts';
import { normalize } from '../core/parse.ts';

type Item = Incoming | { test: Template };
let job: ReturnType<typeof makeJob>;

/** Pack self-test: every declared vector must produce the declared named groups. */
function selfTest(t: Template): string | null {
  for (const v of t.tests) {
    const g = new RegExp(t.pattern, 'i').exec(normalize(v.input))?.groups;
    if (!g || Object.entries(v.expect).some(([k, x]) => g[k] !== x)) return t.id;
  }
  return null;
}

self.onmessage = async (e: MessageEvent<{ type: 'init'; context: Context } | { type: 'run'; items: Item[] }>) => {
  if (e.data.type === 'init') {
    job = makeJob(e.data.context);
    return postMessage({ type: 'ready' });
  }
  for (const item of e.data.items) {
    postMessage({ type: 'start' });
    postMessage({ type: 'result', value: 'test' in item ? selfTest(item.test) : await job(item) });
  }
  postMessage({ type: 'done' });
};
