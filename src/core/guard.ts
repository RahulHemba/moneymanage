// Runs items one at a time in a worker; a stuck regex gets the worker killed and the item marked.
export interface PortLike {
  postMessage(msg: unknown): void;
  terminate(): void;
  onmessage: ((e: { data: any }) => void) | null;
  onerror: ((e: unknown) => void) | null;
}

export function runGuarded<I, C, O>(
  spawn: () => PortLike, context: C, items: I[],
  opts: { timeoutMs: number; startMs: number; chunk: number; onTimeout: (item: I) => O; onProgress?: (done: number) => void }
): Promise<O[]> {
  const out: O[] = [];
  if (!items.length) return Promise.resolve(out);
  return new Promise((resolve, reject) => {
    let worker: PortLike, timer: ReturnType<typeof setTimeout>, restarts = 0;
    const arm = (ms: number) => { clearTimeout(timer); timer = setTimeout(stuck, ms); };
    const sendChunk = () => {
      arm(opts.startMs);
      worker.postMessage({ type: 'run', items: items.slice(out.length, out.length + opts.chunk) });
    };
    const finish = () => { clearTimeout(timer); worker.terminate(); resolve(out); };
    let started = false;
    const start = () => {
      worker = spawn();
      started = false;
      worker.onerror = (e) => { clearTimeout(timer); worker.terminate(); reject(e); };
      worker.onmessage = ({ data }) => {
        if (data.type === 'ready') { started = true; sendChunk(); }
        else if (data.type === 'start') arm(opts.timeoutMs);
        else if (data.type === 'result') { clearTimeout(timer); out.push(data.value as O); arm(opts.startMs); }
        else if (data.type === 'done') {
          opts.onProgress?.(out.length);
          if (out.length >= items.length) finish();
          else sendChunk();
        }
      };
      arm(opts.startMs);
      worker.postMessage({ type: 'init', context });
    };
    function stuck() {
      worker.terminate();
      if (!started || ++restarts > 20) return reject(new Error('parser stopped responding; check your rules and packs'));
      out.push(opts.onTimeout(items[out.length]!));
      if (out.length >= items.length) return resolve(out);
      start();
    }
    start();
  });
}
