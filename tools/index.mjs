// Static, dependency-free code index: files, top-level symbols and relative imports.
// Covers JS/TS and Python only. Absence from the index is not evidence of absence.
import fs from 'node:fs';
import path from 'node:path';
import { walk, STATE_DIR } from './lib.mjs';

const JS = /\.(m?[jt]sx?|cjs)$/;
const PY = /\.py$/;
const JS_SYM = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(function\*?|class|const|let|var|interface|type|enum)\s+([A-Za-z_$][\w$]*)/;
const PY_SYM = /^(def|class|async\s+def)\s+([A-Za-z_]\w*)/;
const JS_IMP = /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"]([^'"]+)['"]/g;
const PY_IMP = /^\s*(?:from\s+(\.*[\w.]*)\s+import|import\s+([\w.]+))/gm;

export const indexPath = (root) => path.join(root, STATE_DIR, 'local', 'index.json');

function resolveImport(from, spec, files) {
  if (!spec.startsWith('.')) return null;
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
  const tries = [base, ...['.js', '.mjs', '.ts', '.tsx', '.jsx', '.py'].map((e) => base + e),
    ...['index.js', 'index.ts', 'index.tsx'].map((i) => `${base}/${i}`), base.replace(/\.js$/, '.ts')];
  return tries.find((t) => files.has(t)) ?? null;
}

export function buildIndex(root) {
  const all = walk(root).filter((f) => JS.test(f) || PY.test(f));
  const fileSet = new Set(all);
  const files = {};
  for (const f of all) {
    const text = fs.readFileSync(path.join(root, f), 'utf8');
    const symbols = [];
    const lines = text.split('\n');
    lines.forEach((line, i) => {
      const m = (JS.test(f) ? JS_SYM : PY_SYM).exec(line);
      if (m) symbols.push({ name: m[2], kind: m[1].replace(/\s+/g, ' '), line: i + 1 });
    });
    const imports = new Set();
    if (JS.test(f)) for (const m of text.matchAll(JS_IMP)) { const r = resolveImport(f, m[1], fileSet); if (r) imports.add(r); }
    else for (const m of text.matchAll(PY_IMP)) {
      const spec = m[1] ?? m[2];
      const rel = spec.startsWith('.') ? spec.replace(/^(\.+)/, (d) => '../'.repeat(d.length - 1) || './').replace(/\./g, '/')
        : './' + spec.replace(/\./g, '/');
      const r = resolveImport(f, rel.replace(/\/\//g, '/'), fileSet) ?? resolveImport(f, '../' + rel.slice(2), fileSet);
      if (r) imports.add(r);
    }
    files[f] = { symbols, imports: [...imports].sort() };
  }
  const index = { built: new Date().toISOString(), files };
  fs.mkdirSync(path.dirname(indexPath(root)), { recursive: true });
  fs.writeFileSync(indexPath(root), JSON.stringify(index));
  return index;
}

export function loadIndex(root) {
  try { return JSON.parse(fs.readFileSync(indexPath(root), 'utf8')); } catch { return buildIndex(root); }
}

export function query(root, kind, arg) {
  const idx = loadIndex(root).files;
  const norm = (arg ?? '').replace(/^\.\//, '');
  switch (kind) {
    case 'search': {
      const hits = [];
      for (const [f, d] of Object.entries(idx)) for (const s of d.symbols) if (s.name.toLowerCase().includes(norm.toLowerCase())) hits.push({ file: f, ...s });
      return hits;
    }
    case 'defines': {
      const hits = [];
      for (const [f, d] of Object.entries(idx)) if (f === norm || f.startsWith(norm.replace(/\/$/, '') + '/')) for (const s of d.symbols) hits.push({ file: f, ...s });
      return hits;
    }
    case 'deps': return (idx[norm]?.imports ?? []).map((file) => ({ file, hop: 1 }));
    case 'impact': { // everything that transitively imports `norm`, with hop distance
      const rev = {};
      for (const [f, d] of Object.entries(idx)) for (const i of d.imports) (rev[i] ??= []).push(f);
      const seen = new Map([[norm, 0]]);
      const queue = [norm];
      while (queue.length) {
        const cur = queue.shift();
        for (const p of rev[cur] ?? []) if (!seen.has(p)) { seen.set(p, seen.get(cur) + 1); queue.push(p); }
      }
      seen.delete(norm);
      return [...seen].map(([file, hop]) => ({ file, hop })).sort((a, b) => a.hop - b.hop || a.file.localeCompare(b.file));
    }
    default: throw new Error(`Unknown query "${kind}". Use search|defines|deps|impact.`);
  }
}
