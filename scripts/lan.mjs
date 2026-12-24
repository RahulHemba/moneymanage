// LAN test server: builds the app (with ?demo) outside dist/ and serves it over HTTPS.
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { build, preview } from 'vite';

const dir = '.cache/lan';
if (!existsSync(`${dir}/server.json`)) {
  console.error('No certificate. Run: powershell -File scripts/lan-cert.ps1 -Ip <this PC\'s Wi-Fi IPv4>');
  process.exit(1);
}
const { ip, passphrase } = JSON.parse(readFileSync(`${dir}/server.json`, 'utf8'));
const outDir = `${dir}/site`;
await build({ mode: 'lan', build: { outDir, emptyOutDir: true }, logLevel: 'warn' });
if (process.argv.includes('--build-only')) process.exit(0);

await preview({
  mode: 'lan',
  build: { outDir },
  preview: { host: '0.0.0.0', port: 8443, strictPort: true, https: { pfx: readFileSync(`${dir}/server.pfx`), passphrase } }
});

// Plain HTTP serves one thing only: the public certificate the phone has to install.
createServer((req, res) => {
  if (req.url !== '/ca.crt') return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': 'application/x-x509-ca-cert', 'Content-Disposition': 'attachment; filename="money-lan-test.crt"' });
  res.end(readFileSync(`${dir}/ca.crt`));
}).listen(8080, '0.0.0.0');

console.log(`certificate  http://${ip}:8080/ca.crt`);
console.log(`app          https://${ip}:8443/`);
console.log(`demo data    https://${ip}:8443/?demo`);
