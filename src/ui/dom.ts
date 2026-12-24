// DOM builder. Text is always inserted as text: there is no HTML sink anywhere in the app.
type Child = Node | string | number | false | null | undefined | Child[];
type Attrs = Record<string, unknown>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (k === 'value') continue; // after children, so <select> can match
    else if (k in el) (el as unknown as Attrs)[k] = v;
    else el.setAttribute(k, String(v));
  }
  el.append(...flat(children));
  if (attrs.value !== undefined) (el as unknown as { value: string }).value = String(attrs.value);
  return el;
}

const flat = (c: Child[]): (Node | string)[] =>
  c.flatMap((x) => (Array.isArray(x) ? flat(x) : x === false || x === null || x === undefined ? [] : [x instanceof Node ? x : String(x)]));

export const card = (title: string, ...body: Child[]) => h('section', { class: 'card' }, title && h('h2', {}, title), body);
export const field = (label: string, control: HTMLElement) => h('label', { class: 'field' }, h('span', {}, label), control);
export const button = (text: string, onclick: () => unknown, kind = '') => h('button', { type: 'button', class: kind, onclick: () => run(onclick) }, text);
export const input = (attrs: Attrs = {}) => h('input', { autocomplete: 'off', ...attrs });
export const select = (options: [string, string][], value?: string, attrs: Attrs = {}) =>
  h('select', { ...attrs, value: value ?? options[0]?.[0] ?? '' }, options.map(([v, t]) => h('option', { value: v }, t)));

let timer: ReturnType<typeof setTimeout>;
export function toast(message: string) {
  const t = document.getElementById('toast')!;
  t.textContent = message;
  t.className = 'show';
  clearTimeout(timer);
  timer = setTimeout(() => (t.className = ''), Math.min(8000, 2000 + message.length * 40));
}

/** Every handler funnels through here so failures are shown, never swallowed. */
export async function run(fn: () => unknown) {
  try {
    await fn();
  } catch (e) {
    toast((e as Error).message || 'something went wrong');
  }
}

export function download(name: string, text: string, type = 'application/octet-stream') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  h('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function pickFile(accept: string, maxBytes: number): Promise<{ name: string; text: string }> {
  return new Promise((resolve, reject) => {
    // attached to the page so Android keeps it alive while the file chooser is open
    document.querySelectorAll('input[data-pick]').forEach((x) => x.remove());
    const el = input({ type: 'file', accept, hidden: true, 'data-pick': '1' });
    document.body.append(el);
    el.onchange = async () => {
      const f = el.files?.[0];
      el.remove();
      if (!f) return;
      if (f.size > maxBytes) return reject(new Error('file is too large'));
      resolve({ name: f.name, text: await f.text() });
    };
    el.click();
  });
}
