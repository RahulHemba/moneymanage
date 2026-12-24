// Lockfile-only dependency checks: registry provenance, npm audit, OSV. Installs nothing.
import { execSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
const pkgs = [];
const bad = [];
for (const [path, p] of Object.entries(lock.packages)) {
  if (!path) continue;
  const name = p.name ?? path.slice(path.lastIndexOf('node_modules/') + 13);
  if (p.link || !p.resolved?.startsWith('https://registry.npmjs.org/') || !p.integrity) bad.push(name);
  pkgs.push({ name, version: p.version });
}
if (bad.length) fail(`non-registry or unverified packages: ${bad.join(', ')}`);

const root = JSON.parse(readFileSync('package.json', 'utf8'));
for (const [n, v] of Object.entries({ ...root.dependencies, ...root.devDependencies })) {
  if (!/^\d+\.\d+\.\d+$/.test(v)) fail(`unpinned dependency ${n}@${v}`);
}

try {
  execSync('npm audit --package-lock-only --audit-level=high', { stdio: 'inherit' });
} catch {
  fail('npm audit reported High/Critical advisories (or could not run)');
}

if (spawnSync('osv-scanner', ['--version']).status === 0) {
  const offline = process.env.OSV_OFFLINE ? ['--offline'] : [];
  const r = spawnSync('osv-scanner', [...offline, '--lockfile=package-lock.json'], { stdio: 'inherit' });
  if (r.status !== 0) fail('osv-scanner reported findings: triage into SECURITY.md');
  process.exit(0);
}

// Fallback without the binary: OSV API (sends public package names + versions only), cached for offline runs.
const cacheFile = '.cache/osv.json';
let report;
try {
  const res = await post('https://api.osv.dev/v1/querybatch', {
    queries: pkgs.map((p) => ({ package: { name: p.name, ecosystem: 'npm' }, version: p.version }))
  });
  const findings = [];
  for (let i = 0; i < res.results.length; i++) {
    for (const v of res.results[i].vulns ?? []) {
      const d = await (await fetch(`https://api.osv.dev/v1/vulns/${encodeURIComponent(v.id)}`)).json();
      findings.push({
        pkg: `${pkgs[i].name}@${pkgs[i].version}`,
        id: v.id,
        aliases: d.aliases ?? [],
        severity: d.database_specific?.severity ?? 'UNKNOWN'
      });
    }
  }
  report = { key: key(), at: new Date().toISOString(), findings };
  mkdirSync('.cache', { recursive: true });
  writeFileSync(cacheFile, JSON.stringify(report));
} catch (e) {
  if (!existsSync(cacheFile)) fail(`OSV unreachable and no cache: ${e.message}`);
  report = JSON.parse(readFileSync(cacheFile, 'utf8'));
  if (report.key !== key()) fail('OSV unreachable and cache is for a different lockfile');
  console.warn(`osv: offline, cached result from ${report.at}`);
}
for (const f of report.findings) console.log(`osv: ${f.severity} ${f.pkg} ${f.id} ${f.aliases.join(' ')}`);
if (report.findings.some((f) => !['LOW', 'MODERATE'].includes(f.severity))) fail('High/Critical/unrated OSV advisory');
console.log(`osv: ok (${pkgs.length} packages, ${report.findings.length} low/moderate)`);

function key() {
  return pkgs.map((p) => `${p.name}@${p.version}`).join(',');
}
async function post(url, body) {
  const r = await fetch(url, { method: 'POST', body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
function fail(msg) {
  console.error('audit: BLOCKED - ' + msg);
  process.exit(1);
}
