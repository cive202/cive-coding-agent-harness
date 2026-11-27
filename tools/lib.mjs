// Shared helpers for cive: argument parsing, file walking, hashing, state IO.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const STATE_DIR = '.cive';
export const SKIP_DIRS = new Set(['.git', 'node_modules', STATE_DIR, 'dist', 'build', '.venv', '__pycache__']);
const MAX_FILE = 1_000_000;

export function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, inline] = a.slice(2).split(/=(.*)/s, 2);
      let v = inline;
      if (v === undefined) {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) { v = next; i++; } else v = true;
      }
      (flags[k] ??= []).push(v);
    } else if (a === '-C') {
      (flags.C ??= []).push(argv[++i]);
    } else pos.push(a);
  }
  const one = (k) => flags[k]?.at(-1);
  const all = (k) => flags[k] ?? [];
  return { pos, one, all, has: (k) => k in flags };
}

export const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

export function walk(root, dir = root, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isSymbolicLink()) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(root, full, out); }
    else if (e.isFile() && fs.statSync(full).size <= MAX_FILE) out.push(path.relative(root, full).split(path.sep).join('/'));
  }
  return out.sort();
}

// Hash of the files a task owns. `scope` is a list of repo-relative paths (file or directory);
// an empty scope means the whole repository.
export function sourceHash(root, scope = []) {
  const prefixes = scope.map((s) => s.replace(/^\.\//, '').replace(/\/$/, '')).filter((s) => s && s !== '.');
  const h = crypto.createHash('sha256');
  for (const f of walk(root)) {
    if (prefixes.length && !prefixes.some((p) => f === p || f.startsWith(p + '/'))) continue;
    h.update(f + '\0').update(fs.readFileSync(path.join(root, f))).update('\0');
  }
  return h.digest('hex');
}

export const statePath = (root) => path.join(root, STATE_DIR, 'project.json');

export function load(root) {
  const p = statePath(root);
  if (!fs.existsSync(p)) throw new CiveError(`No cive state in ${root}. Run \`cive init\` first.`);
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

export function save(root, state) {
  const p = statePath(root);
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n');
  fs.renameSync(tmp, p); // atomic on one filesystem: a crash never leaves half a state file
}

export class CiveError extends Error {}

// Secrets never reach traces or evidence.
export function redact(s) {
  return String(s)
    .replace(/(sk|ghp|gho|xox[baprs])[-_][A-Za-z0-9_-]{16,}/g, '[redacted]')
    .replace(/\b(password|secret|token|api[_-]?key)\s*[=:]\s*\S+/gi, '$1=[redacted]');
}
