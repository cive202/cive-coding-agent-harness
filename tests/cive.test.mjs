import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const BIN = new URL('../tools/cive.mjs', import.meta.url).pathname;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cive-'));
const run = (dir, ...args) => spawnSync('node', [BIN, '-C', dir, ...args], { encoding: 'utf8' });
const ok = (r) => assert.equal(r.status, 0, r.stdout + r.stderr);

function project(risk = 'low', gate = 'ok:test -f a.txt') {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'a.txt'), 'hi');
  ok(run(d, 'init', '--objective', 'demo'));
  ok(run(d, 'task', 'add', '--id', 'T-1', '--outcome', 'thing', '--risk', risk, '--scope', 'a.txt', '--gate', gate));
  ok(run(d, 'task', 'start', 'T-1'));
  return d;
}

test('init refuses to overwrite', () => {
  const d = tmp(); ok(run(d, 'init', '--objective', 'x'));
  assert.equal(run(d, 'init', '--objective', 'x').status, 1);
});

test('completion blocked without proof, allowed after passing gate', () => {
  const d = project();
  assert.match(run(d, 'task', 'complete', '--id', 'T-1').stderr, /gate ok: missing/);
  ok(run(d, 'gate', 'T-1'));
  ok(run(d, 'task', 'complete', '--id', 'T-1'));
});

test('proof goes stale when source changes', () => {
  const d = project(); ok(run(d, 'gate', 'T-1'));
  fs.writeFileSync(path.join(d, 'a.txt'), 'changed');
  assert.match(run(d, 'task', 'complete', '--id', 'T-1').stderr, /stale/);
});

test('failing gate blocks completion', () => {
  const d = project('low', 'bad:false'); assert.equal(run(d, 'gate', 'T-1').status, 1);
  assert.match(run(d, 'task', 'complete', '--id', 'T-1').stderr, /bad: fail/);
});

test('a gate that mutates its own sources cannot pass', () => {
  const d = project('low', 'mut:echo x >> a.txt');
  assert.equal(run(d, 'gate', 'T-1').status, 1);
});

test('medium risk needs review, and review dies when source changes', () => {
  const d = project('medium'); ok(run(d, 'gate', 'T-1'));
  assert.match(run(d, 'task', 'complete', '--id', 'T-1').stderr, /review missing/);
  assert.equal(run(d, 'approve', 'T-1', '--gate', 'independent-review').status, 1); // no --human
  ok(run(d, 'approve', 'T-1', '--gate', 'independent-review', '--human', 'sam', '--reason', 'read diff'));
  fs.writeFileSync(path.join(d, 'a.txt'), 'edit');
  assert.match(run(d, 'task', 'complete', '--id', 'T-1').stderr, /review stale|stale/);
});

test('new-product workflow gates implementation on spec and plan approval', () => {
  const d = tmp();
  ok(run(d, 'init', '--objective', 'x', '--workflow', 'new-product'));
  assert.equal(run(d, 'spec', 'check').status, 1);
  fs.writeFileSync(path.join(d, 'SPEC.md'), '- FR-1: users log in\n- AC-1: login works\n');
  ok(run(d, 'spec', 'check'));
  ok(run(d, 'spec', 'approve', '--human', 'o', '--reason', 'ok'));
  ok(run(d, 'task', 'add', '--id', 'T-1', '--outcome', 'login', '--requirement', 'FR-1', '--gate', 'g:true'));
  assert.equal(run(d, 'task', 'start', 'T-1').status, 1);
  ok(run(d, 'plan', 'approve', '--human', 'o', '--reason', 'ok'));
  ok(run(d, 'gate', 'T-1')); ok(run(d, 'task', 'complete', '--id', 'T-1'));
});

test('unknown requirement fails plan check', () => {
  const d = tmp(); ok(run(d, 'init', '--objective', 'x', '--workflow', 'new-product'));
  fs.writeFileSync(path.join(d, 'SPEC.md'), '- FR-1: a\n- AC-1: b\n');
  ok(run(d, 'spec', 'approve', '--human', 'o', '--reason', 'r'));
  ok(run(d, 'task', 'add', '--id', 'T-1', '--outcome', 'x', '--requirement', 'FR-9', '--gate', 'g:true'));
  assert.equal(run(d, 'plan', 'check').status, 1);
});

test('completing only auto-starts dependents', () => {
  const d = project();
  ok(run(d, 'task', 'add', '--id', 'T-2', '--outcome', 'unrelated', '--gate', 'g:true'));
  ok(run(d, 'task', 'add', '--id', 'T-3', '--outcome', 'dep', '--depends', 'T-1', '--gate', 'g:true'));
  ok(run(d, 'gate', 'T-1'));
  assert.match(run(d, 'task', 'complete', '--id', 'T-1').stdout, /T-3 is now active/);
});

test('brief keeps invariants and omits records over budget', () => {
  const d = project();
  ok(run(d, 'record', 'invariant', '--text', 'never drop the table'));
  for (let i = 0; i < 30; i++) ok(run(d, 'record', 'knowledge', '--title', `k${i}`, '--text', 'x'.repeat(100)));
  const r = run(d, 'brief', '--bytes', '1200'); ok(r);
  assert.match(r.stdout, /never drop the table/); assert.match(r.stdout, /omitted/);
});

test('superseded records leave the brief', () => {
  const d = project();
  ok(run(d, 'record', 'decision', '--title', 'db', '--text', 'use sqlite'));
  ok(run(d, 'record', 'decision', '--title', 'db', '--text', 'use postgres', '--supersedes', 'D-1'));
  const out = run(d, 'brief').stdout; assert.match(out, /postgres/); assert.doesNotMatch(out, /sqlite/);
});

test('index: search, defines and transitive impact', () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'src'));
  fs.writeFileSync(path.join(d, 'src/a.js'), 'export function alpha() {}\n');
  fs.writeFileSync(path.join(d, 'src/b.js'), "import { alpha } from './a.js';\nexport const beta = alpha;\n");
  fs.writeFileSync(path.join(d, 'src/c.js'), "import { beta } from './b.js';\n");
  ok(run(d, 'init', '--objective', 'x')); ok(run(d, 'index'));
  assert.match(run(d, 'query', 'search', 'alph').stdout, /src\/a\.js:1/);
  const impact = run(d, 'query', 'impact', 'src/a.js').stdout;
  assert.match(impact, /src\/b\.js.*hop 1/); assert.match(impact, /src\/c\.js.*hop 2/);
});

test('trace redacts secrets; agent connect is idempotent', () => {
  const d = tmp(); ok(run(d, 'init', '--objective', 'x'));
  ok(run(d, 'trace', '--event', 'papercut', '--message', 'token=abc123 broke'));
  const out = run(d, 'trace', '--list', 'papercut').stdout; assert.doesNotMatch(out, /abc123/);
  ok(run(d, 'agent', 'connect', '--write')); assert.match(run(d, 'agent', 'connect', '--write').stdout, /already connected/);
});

test('checkpoint writes KICKOFF.md', () => {
  const d = project(); ok(run(d, 'checkpoint'));
  assert.match(fs.readFileSync(path.join(d, '.cive/KICKOFF.md'), 'utf8'), /Next action/);
});
