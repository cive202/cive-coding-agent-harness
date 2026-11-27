#!/usr/bin/env node
// cive: a repository-native harness for verifiable, resumable agent work.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseArgs, sha, sourceHash, load, save, statePath, CiveError, redact, STATE_DIR } from './lib.mjs';
import { buildIndex, query } from './index.mjs';

const VERSION = '0.1.0';
const RISKS = ['low', 'medium', 'high', 'critical'];
const now = () => new Date().toISOString();
const need = (v, msg) => { if (v === undefined || v === true || v === '') throw new CiveError(msg); return v; };

function phase(s) {
  if (s.workflow !== 'new-product') return 'implementation';
  if (!s.spec.approved) return 'specification';
  if (!s.plan.approved) return 'planning';
  return 'implementation';
}
const task = (s, id) => s.tasks.find((t) => t.id === need(id, 'Missing task id.')) ?? (() => { throw new CiveError(`No task ${id}.`); })();
const configHash = (t) => sha(JSON.stringify([t.scope, t.gates.map((g) => [g.name, g.cmd])]));

// ---- proof ---------------------------------------------------------------
function freshEvidence(root, s, t) {
  const src = sourceHash(root, t.scope);
  const cfg = configHash(t);
  const byGate = {};
  for (const e of s.evidence.filter((e) => e.task === t.id)) byGate[e.gate] = e; // last wins
  const gates = t.gates.map((g) => {
    const e = byGate[g.name];
    const state = !e ? 'missing' : e.sourceHash !== src || e.configHash !== cfg ? 'stale' : e.outcome;
    return { name: g.name, state };
  });
  return { src, cfg, gates };
}

function reviewState(s, t, fresh) {
  if (t.risk === 'low') return 'not-required';
  const r = s.reviews.filter((r) => r.task === t.id).at(-1);
  if (!r) return 'missing';
  return r.sourceHash === fresh.src && r.configHash === fresh.cfg && r.evidenceKey === evidenceKey(s, t) ? 'approved' : 'stale';
}
const evidenceKey = (s, t) => sha(JSON.stringify(s.evidence.filter((e) => e.task === t.id).map((e) => e.id)));

function blockers(root, s, t) {
  const out = [];
  if (t.status !== 'active') out.push(`task is ${t.status}, not active`);
  if (phase(s) !== 'implementation') out.push(`workflow is in ${phase(s)}`);
  for (const d of t.depends) if (task(s, d).status !== 'done') out.push(`dependency ${d} not done`);
  const f = freshEvidence(root, s, t);
  for (const g of f.gates) if (g.state !== 'pass') out.push(`gate ${g.name}: ${g.state}`);
  const rv = reviewState(s, t, f);
  if (rv === 'missing' || rv === 'stale') out.push(`independent review ${rv}`);
  return out;
}

// ---- commands ------------------------------------------------------------
const cmds = {};

cmds.init = (root, a) => {
  if (fs.existsSync(statePath(root))) throw new CiveError('.cive already exists; refusing to overwrite.');
  const workflow = a.one('workflow') === 'new-product' ? 'new-product' : 'tasks';
  fs.mkdirSync(path.join(root, STATE_DIR, 'evidence'), { recursive: true });
  fs.mkdirSync(path.join(root, STATE_DIR, 'local'), { recursive: true });
  fs.writeFileSync(path.join(root, STATE_DIR, '.gitignore'), 'local/\n');
  const s = { version: 1, created: now(), objective: need(a.one('objective'), 'init needs --objective "..."'),
    workflow, spec: { approved: null }, plan: { approved: null }, tasks: [], records: [], evidence: [], reviews: [], checkpoints: [] };
  save(root, s);
  if (workflow === 'new-product' && !fs.existsSync(path.join(root, 'SPEC.md')))
    fs.writeFileSync(path.join(root, 'SPEC.md'), `# Specification\n\n## Users and outcomes\n\n## Functional requirements\n\n- FR-1: \n\n## Non-functional requirements\n\n- NFR-1: \n\n## Acceptance criteria\n\n- AC-1: \n\n## Non-goals\n\n## Open assumptions\n`);
  console.log(`cive initialised (${workflow}). Phase: ${phase(s)}.`);
};

cmds.status = (root) => {
  const s = load(root);
  console.log(`Objective: ${s.objective}\nWorkflow: ${s.workflow} · phase: ${phase(s)}`);
  for (const t of s.tasks) {
    const f = freshEvidence(root, s, t);
    const gs = f.gates.map((g) => `${g.name}=${g.state}`).join(' ');
    console.log(`  [${t.status.padEnd(6)}] ${t.id} (${t.risk}) ${t.outcome}${gs ? `  ${gs}` : ''}`);
  }
  if (!s.tasks.length) console.log('  (no tasks)');
  console.log(`Next: ${nextAction(root, s)}`);
};

function nextAction(root, s) {
  const ph = phase(s);
  if (ph === 'specification') return 'fill SPEC.md, run `cive spec check`, then get human approval.';
  if (ph === 'planning') return s.tasks.length ? 'run `cive plan check`, then get human plan approval.' : 'add requirement-linked tasks with `cive task add`.';
  const active = s.tasks.find((t) => t.status === 'active');
  if (!active) {
    const q = s.tasks.find((t) => t.status === 'queued');
    return q ? `start ${q.id} with \`cive task start ${q.id}\`.` : 'no open tasks; add one or stop.';
  }
  const b = blockers(root, s, active);
  return b.length ? `${active.id}: ${b[0]}${b.length > 1 ? ` (+${b.length - 1} more)` : ''}. Run \`cive gate ${active.id}\` / review as needed.`
    : `${active.id} is ready: \`cive task complete --id ${active.id}\`.`;
}

cmds.task = (root, a) => {
  const s = load(root);
  const sub = a.pos[1];
  if (sub === 'add') {
    const id = need(a.one('id'), 'task add needs --id');
    if (s.tasks.some((t) => t.id === id)) throw new CiveError(`Task ${id} exists.`);
    const risk = a.one('risk') ?? 'low';
    if (!RISKS.includes(risk)) throw new CiveError(`--risk must be one of ${RISKS.join('|')}`);
    const gates = a.all('gate').map((g) => {
      const i = String(g).indexOf(':');
      if (i < 1) throw new CiveError(`--gate must look like name:command, got "${g}"`);
      return { name: g.slice(0, i), cmd: g.slice(i + 1), mandatory: true };
    });
    if (!gates.length) throw new CiveError('A task needs at least one executable --gate name:command.');
    const reqs = a.all('requirement');
    if (s.workflow === 'new-product' && !reqs.length) throw new CiveError('new-product tasks need --requirement IDs from SPEC.md.');
    s.tasks.push({ id, outcome: need(a.one('outcome'), 'task add needs --outcome'), risk, scope: a.all('scope'), requirements: reqs,
      depends: a.all('depends'), gates, status: 'queued', created: now() });
    save(root, s);
    console.log(`Added ${id}.`);
  } else if (sub === 'start') {
    const t = task(s, a.pos[2]);
    if (phase(s) !== 'implementation') throw new CiveError(`Cannot start work during ${phase(s)}.`);
    if (s.tasks.some((x) => x.status === 'active' && x.id !== t.id)) throw new CiveError('Another task is active; complete or pause it first.');
    t.status = 'active'; save(root, s); console.log(`${t.id} active.`);
  } else if (sub === 'pause') {
    const t = task(s, a.pos[2]); t.status = 'queued'; save(root, s); console.log(`${t.id} paused.`);
  } else if (sub === 'complete') {
    const t = task(s, a.one('id'));
    const b = blockers(root, s, t);
    if (b.length) throw new CiveError(`Cannot complete ${t.id}:\n  - ${b.join('\n  - ')}`);
    t.status = 'done'; t.completed = now();
    // Only a task that was waiting on this one starts automatically; anything else must be named.
    const nextId = a.one('next');
    const nxt = nextId ? task(s, nextId) : s.tasks.find((x) => x.status === 'queued' && x.depends.includes(t.id) && x.depends.every((d) => task(s, d).status === 'done'));
    if (nxt) nxt.status = 'active';
    save(root, s);
    console.log(`${t.id} done.${nxt ? ` ${nxt.id} is now active.` : ''}`);
  } else throw new CiveError('Usage: cive task add|start|pause|complete');
};

cmds.gate = (root, a) => {
  const s = load(root);
  const t = task(s, a.pos[1]);
  const timeout = Number(a.one('timeout') ?? 600) * 1000;
  let failed = 0;
  for (const g of t.gates) {
    const before = sourceHash(root, t.scope);
    const started = now();
    const r = spawnSync('sh', ['-c', g.cmd], { cwd: root, encoding: 'utf8', timeout, maxBuffer: 16e6 });
    const after = sourceHash(root, t.scope);
    const mutated = before !== after;
    const outcome = r.status === 0 && !mutated && !r.error ? 'pass' : 'fail';
    const id = `${t.id}-${g.name}-${Date.now()}`;
    const rec = { id, task: t.id, gate: g.name, cmd: g.cmd, started, finished: now(), exit: r.status, outcome,
      sourceHash: after, configHash: configHash(t), note: mutated ? 'gate modified its own sources; cannot certify itself' : undefined,
      output: redact(((r.stdout ?? '') + (r.stderr ?? '')).slice(-4000)) };
    rec.integrity = sha(JSON.stringify({ ...rec, integrity: undefined }));
    fs.writeFileSync(path.join(root, STATE_DIR, 'evidence', `${id}.json`), JSON.stringify(rec, null, 2));
    s.evidence.push({ id, task: t.id, gate: g.name, outcome, sourceHash: after, configHash: rec.configHash, integrity: rec.integrity, at: rec.finished });
    if (outcome !== 'pass') failed++;
    console.log(`${outcome.toUpperCase()}  ${g.name}${mutated ? '  (mutated sources)' : ''}`);
  }
  save(root, s);
  if (failed) process.exitCode = 1;
};

cmds.approve = (root, a) => {
  const s = load(root);
  const t = task(s, a.pos[1]);
  if (a.one('gate') !== 'independent-review') throw new CiveError('Only --gate independent-review can be approved.');
  const human = need(a.one('human'), 'Review needs --human NAME. Never approve on someone else\'s behalf.');
  const reason = need(a.one('reason'), 'Review needs --reason.');
  const f = freshEvidence(root, s, t);
  const bad = f.gates.filter((g) => g.state !== 'pass');
  if (bad.length) throw new CiveError(`Review needs current passing proof first: ${bad.map((g) => `${g.name}=${g.state}`).join(', ')}`);
  s.reviews.push({ task: t.id, human, reason, sourceHash: f.src, configHash: f.cfg, evidenceKey: evidenceKey(s, t), at: now() });
  save(root, s);
  console.log(`Review of ${t.id} recorded for ${human}; bound to current source and proof.`);
};

cmds.record = (root, a) => {
  const s = load(root);
  const kind = a.pos[1];
  if (!['knowledge', 'decision', 'assumption', 'invariant'].includes(kind)) throw new CiveError('Usage: cive record knowledge|decision|assumption|invariant --text ... [--title --source --supersedes ID]');
  const rec = { id: `${kind[0].toUpperCase()}-${s.records.filter((r) => r.kind === kind).length + 1}`, kind,
    title: a.one('title'), text: need(a.one('text'), 'record needs --text'), source: a.one('source'), at: now() };
  if ((kind === 'decision' || kind === 'knowledge') && !rec.title) throw new CiveError(`${kind} needs --title`);
  if (a.one('supersedes')) {
    const old = s.records.find((r) => r.id === a.one('supersedes'));
    if (!old) throw new CiveError(`No record ${a.one('supersedes')}.`);
    old.supersededBy = rec.id;
  }
  s.records.push(rec); save(root, s); console.log(`Recorded ${rec.id}.`);
};

function specIds(root) {
  const p = path.join(root, 'SPEC.md');
  if (!fs.existsSync(p)) throw new CiveError('SPEC.md is missing.');
  const text = fs.readFileSync(p, 'utf8');
  return { text, ids: new Set([...text.matchAll(/\b((?:FR|NFR|AC)-\d+)[ \t]*:[ \t]*\S/g)].map((m) => m[1])) };
}

cmds.spec = (root, a) => {
  const s = load(root);
  const { text, ids } = specIds(root);
  const problems = [];
  for (const p of ['FR', 'AC']) if (![...ids].some((i) => i.startsWith(p + '-'))) problems.push(`no filled ${p}-* requirement`);
  if (/\b(TBD|TODO|XXX)\b/.test(text)) problems.push('placeholder text (TBD/TODO/XXX) remains');
  if (a.pos[1] === 'approve') {
    if (problems.length) throw new CiveError(`Spec not approvable:\n  - ${problems.join('\n  - ')}`);
    s.spec.approved = { human: need(a.one('human'), 'spec approve needs --human NAME'), reason: need(a.one('reason'), 'needs --reason'), hash: sha(text), at: now() };
    save(root, s); console.log('Specification approved.');
  } else {
    console.log(problems.length ? `Spec check failed:\n  - ${problems.join('\n  - ')}` : `Spec ok (${ids.size} requirements).`);
    if (problems.length) process.exitCode = 1;
  }
};

cmds.plan = (root, a) => {
  const s = load(root);
  const problems = [];
  if (s.workflow === 'new-product') {
    if (!s.spec.approved) problems.push('specification not approved');
    else if (s.spec.approved.hash !== sha(specIds(root).text)) problems.push('SPEC.md changed since approval');
  }
  if (!s.tasks.length) problems.push('no tasks');
  const known = s.workflow === 'new-product' ? specIds(root).ids : null;
  for (const t of s.tasks) {
    for (const r of t.requirements) if (known && !known.has(r)) problems.push(`${t.id}: unknown requirement ${r}`);
    for (const d of t.depends) if (!s.tasks.some((x) => x.id === d)) problems.push(`${t.id}: unknown dependency ${d}`);
  }
  if (a.pos[1] === 'approve') {
    if (problems.length) throw new CiveError(`Plan not approvable:\n  - ${problems.join('\n  - ')}`);
    s.plan.approved = { human: need(a.one('human'), 'plan approve needs --human NAME'), reason: need(a.one('reason'), 'needs --reason'), at: now() };
    const first = a.one('next') ? task(s, a.one('next')) : s.tasks.find((t) => !t.depends.length);
    if (first) first.status = 'active';
    save(root, s); console.log(`Plan approved.${first ? ` ${first.id} active.` : ''}`);
  } else {
    console.log(problems.length ? `Plan check failed:\n  - ${problems.join('\n  - ')}` : 'Plan ok.');
    if (problems.length) process.exitCode = 1;
  }
};

// A bounded packet: invariants and active decisions always; the rest ranked by word overlap with the task.
function brief(root, s, bytes = 8000) {
  const active = s.tasks.find((t) => t.status === 'active');
  const words = new Set(`${active?.outcome ?? ''} ${active?.scope?.join(' ') ?? ''}`.toLowerCase().match(/\w{4,}/g) ?? []);
  const live = s.records.filter((r) => !r.supersededBy);
  const must = live.filter((r) => r.kind === 'invariant');
  const rest = live.filter((r) => r.kind !== 'invariant')
    .map((r) => ({ r, score: (`${r.title ?? ''} ${r.text}`.toLowerCase().match(/\w{4,}/g) ?? []).filter((w) => words.has(w)).length }))
    .sort((x, y) => y.score - x.score).map((x) => x.r);
  const lines = [`# Brief`, `Objective: ${s.objective}`, `Phase: ${phase(s)}`, `Next: ${nextAction(root, s)}`];
  if (active) lines.push(`Active: ${active.id} — ${active.outcome}`, `Scope: ${active.scope.join(', ') || '(whole repo)'}`, `Gates: ${active.gates.map((g) => g.name).join(', ')}`);
  lines.push('', '## Invariants', ...(must.map((r) => `- [${r.id}] ${r.text}`)), '', '## Records (most relevant first)');
  let omitted = 0;
  for (const r of rest) {
    const line = `- [${r.id}] ${r.title ? r.title + ': ' : ''}${r.text}`;
    if (Buffer.byteLength(lines.join('\n') + '\n' + line) > bytes - 120) { omitted++; continue; }
    lines.push(line);
  }
  if (omitted) lines.push(`(${omitted} records omitted for budget; full text is in .cive/project.json)`);
  const out = lines.join('\n');
  if (Buffer.byteLength(out) > bytes) throw new CiveError(`Required context exceeds ${bytes} bytes; raise --bytes.`);
  return out;
}
cmds.brief = (root, a) => console.log(brief(root, load(root), Number(a.one('bytes') ?? 8000)));

cmds.checkpoint = (root) => {
  const s = load(root);
  const done = s.tasks.filter((t) => t.status === 'done').map((t) => t.id);
  const active = s.tasks.find((t) => t.status === 'active');
  const bl = active ? blockers(root, s, active) : [];
  const kickoff = `# Kickoff (generated by cive; do not edit)\n\nObjective: ${s.objective}\nPhase: ${phase(s)}\n\n` +
    `Done: ${done.join(', ') || 'none'}\nCurrent: ${active ? `${active.id} — ${active.outcome}` : 'none'}\n` +
    `Evidence: ${s.evidence.length} receipts\nBlocker: ${bl.join('; ') || 'none'}\nNext action: ${nextAction(root, s)}\n`;
  fs.writeFileSync(path.join(root, STATE_DIR, 'KICKOFF.md'), kickoff);
  s.checkpoints.push({ at: now(), done: done.length });
  save(root, s);
  console.log(kickoff);
  console.log('Resume prompt:\n  Read .cive/KICKOFF.md, run `cive status` and `cive brief`, verify source and proof, then continue the active task.');
  const git = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' });
  if (git.status === 0 && git.stdout.trim()) console.log('Warning: uncommitted changes in working tree.');
};

cmds.index = (root) => { const i = buildIndex(root); console.log(`Indexed ${Object.keys(i.files).length} files.`); };
cmds.query = (root, a) => {
  const hits = query(root, a.pos[1], a.pos[2]);
  if (a.has('json')) return console.log(JSON.stringify(hits, null, 2));
  for (const h of hits) console.log(`${h.file}${h.line ? `:${h.line}` : ''}${h.name ? `  ${h.kind} ${h.name}` : ''}${h.hop ? `  hop ${h.hop}` : ''}`);
  if (!hits.length) console.log('(no results; the index only covers JS/TS/Python)');
};

cmds.trace = (root, a) => {
  const dir = path.join(root, STATE_DIR, 'local');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'trace.jsonl');
  if (a.has('list')) {
    const ev = a.one('list') === true ? null : a.one('list');
    if (fs.existsSync(file)) for (const l of fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)) { const j = JSON.parse(l); if (!ev || j.event === ev) console.log(`${j.at} ${j.event}: ${j.message}`); }
    return;
  }
  fs.appendFileSync(file, JSON.stringify({ at: now(), event: need(a.one('event'), 'trace needs --event'), message: redact(need(a.one('message'), 'trace needs --message')) }) + '\n');
  console.log('Trace recorded (local, redacted).');
};

cmds.agent = (root, a) => {
  if (a.pos[1] !== 'connect') throw new CiveError('Usage: cive agent connect [--write]');
  const block = `<!-- cive:start -->\n## cive\nThis repo uses cive. Before editing: read \`.cive/KICKOFF.md\`, run \`cive brief\`, report state → evidence → blocker → next action.\nComplete tasks only through \`cive task complete\`; never edit \`.cive/project.json\` by hand; never approve reviews or specs on a human's behalf.\n<!-- cive:end -->\n`;
  const targets = [a.has('codex') && 'AGENTS.md', a.has('claude') && 'CLAUDE.md'].filter(Boolean);
  if (!targets.length) targets.push('AGENTS.md', 'CLAUDE.md');
  for (const f of targets) {
    const p = path.join(root, f);
    const cur = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
    if (cur.includes('<!-- cive:start -->')) { console.log(`${f}: already connected`); continue; }
    if (a.has('write')) { fs.writeFileSync(p, cur + (cur && !cur.endsWith('\n') ? '\n' : '') + block); console.log(`${f}: connected`); }
    else console.log(`${f}: would append cive block (use --write)`);
  }
};

function help() {
  console.log(`cive ${VERSION} — repository-native harness for verifiable, resumable agent work

  cive init --objective "..." [--workflow new-product]
  cive status | brief [--bytes N] | checkpoint
  cive spec check|approve --human N --reason R
  cive plan check|approve --human N --reason R [--next ID]
  cive task add --id ID --outcome T [--risk low|medium|high|critical] [--scope P]... [--requirement R]... [--depends ID]... --gate name:cmd...
  cive task start|pause ID | task complete --id ID [--next ID]
  cive gate ID [--timeout SECS]
  cive approve ID --gate independent-review --human N --reason R
  cive record knowledge|decision|assumption|invariant --text T [--title T --source S --supersedes ID]
  cive index | query search|defines|deps|impact ARG [--json]
  cive trace --event E --message M | trace --list [EVENT]
  cive agent connect [--claude|--codex] [--write]

Run against another directory with -C DIR.`);
}

export function main(argv) {
  const a = parseArgs(argv);
  const cmd = a.pos[0];
  if (!cmd || cmd === 'help' || a.has('help')) return help();
  if (cmd === 'version') return console.log(VERSION);
  if (!cmds[cmd]) { console.error(`Unknown command "${cmd}". Try \`cive help\`.`); process.exitCode = 2; return; }
  const root = path.resolve(a.one('C') ?? '.');
  try { cmds[cmd](root, a); }
  catch (e) { if (e instanceof CiveError) { console.error(`cive: ${e.message}`); process.exitCode = 1; } else throw e; }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url).pathname)) main(process.argv.slice(2));
