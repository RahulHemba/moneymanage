import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

const CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "require-trusted-types-for 'script'",
  'trusted-types mm'
].join('; ');

/** CSP only in built output: the dev server needs inline styles for HMR. */
function hardening(allowDemo: boolean): Plugin {
  return {
    name: 'mm-hardening',
    apply: 'build',
    transformIndexHtml: () => [
      { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' }
    ],
    generateBundle: {
      order: 'post',
      handler(_opts, bundle) {
        for (const item of Object.values(bundle)) {
          if (!allowDemo && item.type === 'chunk' && item.code.includes('SYNTH-')) this.error('test data generator leaked into the build');
        }
        const pub = readdirSync('public');
        const files = ['./', ...Object.keys(bundle).filter((f) => f !== 'sw.js'), ...pub].map((f) =>
          f === './' ? f : './' + f
        );
        const hash = createHash('sha256');
        for (const [name, item] of Object.entries(bundle)) {
          hash.update(name).update(item.type === 'chunk' ? item.code : item.source);
        }
        for (const f of pub) hash.update(readFileSync('public/' + f));
        const sw = bundle['sw.js'];
        if (!sw || sw.type !== 'chunk') this.error('sw.js chunk missing');
        sw.code = sw.code
          .replace('__PRECACHE__', JSON.stringify([...new Set(files)]))
          .replace('__VERSION__', JSON.stringify(hash.digest('hex').slice(0, 12)));
      }
    }
  };
}

export default defineConfig(({ command, mode }) => ({
  base: './',
  // fake demo data: dev server and the LAN test build only, never the published build
  define: { __DEMO__: JSON.stringify(command === 'serve' || mode === 'lan') },
  plugins: [hardening(mode === 'lan')],
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    modulePreload: { polyfill: false },
    rollupOptions: {
      input: { main: 'index.html', sw: 'src/sw/sw.ts' },
      output: { entryFileNames: (c) => (c.name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js') }
    }
  }
}));
