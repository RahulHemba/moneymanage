// Pre-push gate: wipe ephemeral artifacts, then block personal/synthetic data in files and git history.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

const EPHEMERAL = ['.tmp', 'dist', 'coverage', '.cache/seed', 'node_modules/.vite', 'node_modules/.vitest'];
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.cache']);
const BAD_FILE = /\.(jsonl|csv|mmbk|xlsx|xls|pdf|eml|env)(\.txt)?$|(^|\/)\.env|\.local(\.|$)|(^|\/)(packs|backups)\//i;

// Rules run on every text file except the lockfile.
export const RULES = [
  ['synthetic-record marker', /SYNTH-[0-9a-f]{6}/],
  ['email address', /[A-Z0-9._%+-]+@[A-Z0-9-]+\.(com|in|net|org)\b/i],
  ['UPI id', /\b[a-z0-9._-]{3,}@(ok(axis|sbi|icici|hdfcbank)|ybl|ibl|axl|paytm|upi|apl)\b/i],
  ['Indian mobile number', /(?<![\w.])(\+91[ -]?)?[6-9]\d{9}(?![\w.])/],
  ['masked account number', /(a\/c|acct|card)\s*(no\.?\s*)?[x*]{2,}\d{3,6}/i]
];

export function scanText(text, denylist = []) {
  const hits = RULES.filter(([, re]) => re.test(text)).map(([name]) => name);
  const low = text.toLowerCase();
  denylist.forEach((term, i) => low.includes(term.toLowerCase()) && hits.push(`denylist term #${i + 1}`));
  return hits;
}

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(p, out); }
    else out.push(relative('.', p).replaceAll('\\', '/'));
  }
  return out;
}

function git(args, opts = {}) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['pipe', 'pipe', 'ignore'], ...opts });
}

function main() {
  for (const d of EPHEMERAL) rmSync(d, { recursive: true, force: true });

  const denyFile = '.gate-denylist.local';
  const deny = existsSync(denyFile)
    ? readFileSync(denyFile, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#'))
    : [];
  const problems = [];

  let isRepo = false;
  try { isRepo = git(['rev-parse', '--is-inside-work-tree']).trim() === 'true'; } catch { /* no git */ }

  // Files that would be committed.
  const files = isRepo
    ? git(['ls-files', '-co', '--exclude-standard', '-z']).split('\0').filter(Boolean)
    : walk('.').filter((f) => !/\.local(\.|$)/.test(f));
  for (const f of files) {
    if (BAD_FILE.test(f)) { problems.push(`${f}: forbidden file type`); continue; }
    if (!existsSync(f) || f.endsWith('.png') || f === 'package-lock.json' || statSync(f).size > 2e6) continue;
    for (const hit of scanText(readFileSync(f, 'utf8'), deny)) problems.push(`${f}: ${hit}`);
  }

  // Every blob and author ever committed.
  if (isRepo) {
    let objects = '';
    try { objects = git(['rev-list', '--all', '--objects']); } catch { /* empty repo */ }
    for (const line of objects.split('\n')) {
      const [sha, ...rest] = line.split(' ');
      const path = rest.join(' ');
      if (!path || path === 'package-lock.json' || path.endsWith('.png')) continue;
      if (git(['cat-file', '-t', sha]).trim() !== 'blob') continue;
      if (BAD_FILE.test(path)) problems.push(`history ${sha.slice(0, 8)} ${path}: forbidden file type`);
      for (const hit of scanText(git(['cat-file', 'blob', sha]), deny)) {
        problems.push(`history ${sha.slice(0, 8)} ${path}: ${hit}`);
      }
    }
    let who = '';
    try { who = git(['log', '--all', '--format=%an <%ae>%n%cn <%ce>%n%B']); } catch { /* empty repo */ }
    const personal = scanText(who.replace(/(?:[\w.+-]+@users\.noreply\.|\bnoreply@)github\.com/g, ''), deny);
    if (personal.length) problems.push(`commit metadata: ${personal.join(', ')} (use a GitHub noreply address)`);
  }

  if (!deny.length) console.warn(`gate: no ${denyFile}; only generic patterns checked`);
  if (!isRepo) console.warn('gate: not a git repository (or git missing); history not checked');
  if (problems.length) {
    console.error('gate: BLOCKED\n  ' + [...new Set(problems)].join('\n  '));
    process.exit(1);
  }
  console.log(`gate: ok (${files.length} files${isRepo ? ' + history' : ''})`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
