import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { addEntry, createCase, exportCase, listCases, loadCase, readEntryText, searchCases } from '../src/index.js';
import { findSecrets } from '../src/secrets.js';
import { loadConfig, writeConfig } from '../src/config.js';
async function tmp(): Promise<string> { return fs.mkdtemp(path.join(os.tmpdir(), 'clipcase-test-')); }
function cli(cwd: string, ...args: string[]) { return spawnSync(process.execPath, [path.resolve('dist/src/cli.js'), ...args], { cwd, encoding: 'utf8' }); }
test('creates cases and captures deterministic entry metadata', async () => {
  const dir = await tmp();
  await createCase(dir, 'Bug Login', 'Bug Login', new Date('2026-01-01T00:00:00.000Z'));
  const entry = await addEntry(dir, {
    caseName: 'bug-login',
    text: 'hello repro\n',
    source: 'terminal',
    tags: ['repro'],
    now: new Date('2026-01-01T00:01:00.000Z'),
  });

  assert.equal(entry.id, '20260101T000100Z-4e17aeaa9041');
  assert.equal(entry.source, 'terminal');
  assert.deepEqual(entry.tags, ['repro']);
});

test('rejects case identifiers that do not produce a meaningful slug', async () => {
  const dir = await tmp();
  const existing = await createCase(dir, 'case', 'Existing Case', new Date('2026-01-01T00:00:00.000Z'));
  const index = path.join(dir, 'case', 'index.json');
  const before = await fs.readFile(index, 'utf8');

  await assert.rejects(() => createCase(dir, '!!!'), /Invalid case name: !!!/);
  await assert.rejects(() => loadCase(dir, '@@@'), /Invalid case name: @@@/);
  await assert.rejects(() => addEntry(dir, { caseName: '###', text: 'must not be saved' }), /Invalid case name: ###/);

  assert.equal(await fs.readFile(index, 'utf8'), before);
  assert.deepEqual(await fs.readdir(path.join(dir, 'case', 'entries')), []);
  assert.deepEqual(await loadCase(dir, 'case'), existing);
});
test('keeps identical same-second captures as distinct, ordered entries', async () => {
  const dir = await tmp();
  await createCase(dir, 'collision');
  const now = new Date('2026-01-01T00:00:01.100Z');
  const first = await addEntry(dir, { caseName: 'collision', text: 'same content', now });
  const second = await addEntry(dir, {
    caseName: 'collision',
    text: 'same content',
    now: new Date('2026-01-01T00:00:01.900Z'),
  });

  assert.equal(first.id, '20260101T000001Z-a636bd7cd420');
  assert.equal(second.id, `${first.id}-000001`);
  assert.notEqual(first.path, second.path);
  const meta = await loadCase(dir, 'collision');
  assert.deepEqual(meta.entries.map((entry) => entry.id), [first.id, second.id]);
  assert.deepEqual(meta.entries.map((entry) => entry.hash), [first.hash, first.hash]);
  assert.deepEqual(meta.entries.map((entry) => entry.bytes), [12, 12]);
  assert.equal((await searchCases(dir, 'same content')).length, 2);
  const exported = await exportCase(dir, 'collision');
  assert.ok(exported.indexOf(`## ${first.id}\n`) < exported.indexOf(`## ${second.id}\n`));
});

test('blocks likely secrets unless explicitly allowed', async () => {
  const dir = await tmp();
  await createCase(dir, 'secret-case');
  await assert.rejects(
    () => addEntry(dir, { caseName: 'secret-case', text: 'token=abcdefghijklmnopqrstuvwxyz123456' }),
    /Refusing to save/,
  );
  const entry = await addEntry(dir, {
    caseName: 'secret-case',
    text: 'token=abcdefghijklmnopqrstuvwxyz123456',
    allowSecret: true,
  });

  assert.ok(entry.id);
  assert.equal(findSecrets('AKIAABCDEFGHIJKLMNOP').length, 1);
  assert.equal(findSecrets('npm_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKL').length, 1);
});

test('findSecrets detects shorter GitHub token formats without returning matched values', () => {
  const tokens = [
    `ghp_${'A'.repeat(24)}`,
    `ghs_${'b'.repeat(24)}`,
    `github_pat_${'C'.repeat(24)}`,
  ];

  for (const token of tokens) {
    const findings = findSecrets(`credential=${token}`);
    assert.deepEqual(findings.map(({ label }) => label), ['GitHub token']);
    assert.equal(JSON.stringify(findings).includes(token), false);
  }
});

test('findSecrets returns deterministic results across repeated calls', () => {
  const matchingText = 'AKIAABCDEFGHIJKLMNOP';
  const expected = findSecrets(matchingText);

  assert.equal(expected.length, 1);
  assert.deepEqual(findSecrets(matchingText), expected);
  assert.deepEqual(findSecrets('ordinary clipboard text'), []);
  assert.deepEqual(findSecrets(matchingText), expected);
});

test('lists, searches, and exports case content', async () => {
  const dir = await tmp();
  await createCase(dir, 'bug-login', 'Login Bug');
  await addEntry(dir, {
    caseName: 'bug-login',
    text: 'expired cookie causes failure',
    source: 'terminal',
    tags: ['auth'],
  });

  assert.equal((await listCases(dir)).length, 1);
  const results = await searchCases(dir, 'cookie');
  assert.equal(results.length, 1);
  const exported = await exportCase(dir, 'bug-login');
  assert.match(exported, /# Login Bug/);
  assert.match(exported, /expired cookie/);
});

test('distinguishes missing, malformed, and unreadable case indexes', async () => {
  const dir = await tmp();
  await assert.rejects(() => loadCase(dir, 'missing'), (error: unknown) => error instanceof Error && error.message === 'Case not found: missing');
  await createCase(dir, 'malformed');
  await fs.writeFile(path.join(dir, 'malformed', 'index.json'), '{broken');
  await assert.rejects(() => loadCase(dir, 'malformed'), /Invalid case metadata for malformed .*index\.json/);
  await fs.mkdir(path.join(dir, 'unreadable', 'index.json'), { recursive: true });
  await assert.rejects(() => loadCase(dir, 'unreadable'), /Cannot read case metadata for unreadable .*index\.json/);
  await assert.rejects(() => listCases(dir), /Invalid case metadata for malformed/);
});
test('CLI list and show report corrupt metadata while missing show keeps exit 2', async () => {
  const cwd = await tmp();
  await writeConfig('.clipcase', cwd);
  const storage = path.join(cwd, '.clipcase');
  await createCase(storage, 'broken');
  await fs.writeFile(path.join(storage, 'broken', 'index.json'), '{broken');
  const list = cli(cwd, 'list');
  assert.equal(list.status, 4);
  assert.match(list.stderr, /Invalid case metadata for broken .*index\.json/);
  const show = cli(cwd, 'show', 'broken');
  assert.equal(show.status, 4);
  assert.match(show.stderr, /Invalid case metadata for broken .*index\.json/);
  const missing = cli(cwd, 'show', 'missing');
  assert.equal(missing.status, 2);
  assert.equal(missing.stderr, 'Case not found: missing\n');
});
test('rejects valid JSON with malformed case and entry metadata', async () => {
  const dir = await tmp();
  await createCase(dir, 'broken');
  const index = path.join(dir, 'broken', 'index.json');
  const valid = await loadCase(dir, 'broken');
  const invalidCases: Array<[unknown, string]> = [
    [{ name: 'broken' }, 'title'],
    [{ ...valid, updatedAt: 42 }, 'updatedAt'],
    [{ ...valid, entries: {} }, 'entries'],
    [{ ...valid, entries: [{ id: 'entry' }] }, 'entries[0].caseName'],
    [{ ...valid, entries: [{ id: 'entry', caseName: 'broken', createdAt: valid.createdAt, source: 'stdin', tags: ['ok', 7], hash: 'abc', bytes: 1, path: 'entries/entry.md' }] }, 'entries[0].tags[1]'],
    [{ ...valid, entries: [{ id: 'entry', caseName: 'broken', createdAt: valid.createdAt, source: 'stdin', tags: [], hash: 'abc', bytes: -1, path: 'entries/entry.md' }] }, 'entries[0].bytes'],
  ];
  for (const [metadata, field] of invalidCases) {
    await fs.writeFile(index, JSON.stringify(metadata));
    await assert.rejects(() => loadCase(dir, 'broken'), new RegExp(`Invalid case metadata for broken .* ${field.replace(/[\[\].]/g, '\\$&')}`));
  }
});
test('CLI commands reject malformed metadata without a stack trace or partial write', async () => {
  const cwd = await tmp();
  await writeConfig('.clipcase', cwd);
  const storage = path.join(cwd, '.clipcase');
  const meta = await createCase(storage, 'broken');
  const index = path.join(storage, 'broken', 'index.json');
  await fs.writeFile(index, JSON.stringify({ ...meta, entries: [{ id: 'bad' }] }));
  const commands = [
    ['list'], ['show', 'broken'], ['search', 'needle'], ['export', 'broken'], ['add', 'broken'],
  ];
  for (const args of commands) {
    const result = args[0] === 'add'
      ? spawnSync(process.execPath, [path.resolve('dist/src/cli.js'), ...args], { cwd, encoding: 'utf8', input: 'evidence text\n' })
      : cli(cwd, ...args);
    assert.equal(result.status, 4, args.join(' '));
    assert.match(result.stderr, /Invalid case metadata for broken .* entries\[0\]\.caseName/);
    assert.doesNotMatch(result.stderr, /\n\s+at /);
  }
  assert.deepEqual(await fs.readdir(path.join(storage, 'broken', 'entries')), []);
});
test('rejects entry paths that escape the case entries directory', async () => {
  const dir = await tmp();
  const meta = await createCase(dir, 'path-guard');
  const outside = path.join(dir, 'outside.md');
  await fs.writeFile(outside, 'outside data');
  const malicious = { id: 'outside', caseName: meta.name, createdAt: meta.createdAt, source: 'stdin', tags: [], hash: '0'.repeat(64), bytes: 12, path: '../outside.md' };

  await assert.rejects(() => readEntryText(dir, meta, malicious), /Invalid entry path .* expected a file directly inside entries/);
  assert.equal(await fs.readFile(outside, 'utf8'), 'outside data');
});

test('rejects truncated or tampered entry content using stored byte count and hash', async () => {
  const dir = await tmp();
  await createCase(dir, 'integrity');
  const entry = await addEntry(dir, { caseName: 'integrity', text: 'original evidence\n' });
  const filename = path.join(dir, 'integrity', entry.path);
  const original = await fs.readFile(filename);

  await fs.writeFile(filename, original.subarray(0, original.length - 8));
  const meta = await loadCase(dir, 'integrity');
  await assert.rejects(() => readEntryText(dir, meta, entry), /Corrupt entry .*expected .* bytes, found/);

  await fs.writeFile(filename, original.toString('utf8').replace('original evidence', 'tampered evidence'));
  await assert.rejects(() => readEntryText(dir, meta, entry), /content integrity check failed/);
});

test('round-trips arbitrary entry text and safely serializes metadata', async () => {
  const dir = await tmp();
  await createCase(dir, 'hostile-markdown');
  const text = 'before\n```\nmiddle\n`````text\nafter\n';
  const source = 'terminal\nforged: field [link](https://example.test), "quoted"';
  const tags = ['comma, tag', 'brackets [x]', 'quote " and ` tick', 'line\nbreak'];
  const entry = await addEntry(dir, { caseName: 'hostile-markdown', text, source, tags });
  const meta = await loadCase(dir, 'hostile-markdown');
  const stored = await fs.readFile(path.join(dir, 'hostile-markdown', entry.path), 'utf8');

  assert.equal(await readEntryText(dir, meta, entry), text);
  assert.equal(JSON.parse(stored.match(/^source: (.*)$/m)?.[1] ?? ''), source);
  assert.deepEqual(JSON.parse(stored.match(/^tags: (.*)$/m)?.[1] ?? ''), [...tags].sort());
  assert.match(stored, /\n``````text\n/);

  const exported = await exportCase(dir, 'hostile-markdown');
  assert.match(exported, /- Source: `terminal\\nforged: field \[link\]\(https:\/\/example\.test\), \\"quoted\\"`/);
  assert.match(exported, /- Tags: `brackets \[x\]` `comma, tag` `line\\nbreak` ``quote \\" and ` tick``/);
  assert.match(exported, /\n``````text\nbefore\n```\nmiddle\n`````text\nafter\n``````\n/);
});
test('writes and loads relative and absolute local config paths', async () => {
  const dir = await tmp();
  await writeConfig('notes', dir);
  const relative = await loadConfig(dir);
  assert.equal(relative.storageDir, path.join(dir, 'notes'));

  const absoluteDir = path.join(await tmp(), 'cases');
  await fs.writeFile(path.join(dir, '.clipcase.json'), JSON.stringify({ storageDir: absoluteDir }));
  const absolute = await loadConfig(dir);
  assert.equal(absolute.storageDir, absoluteDir);
});

test('detects GitHub token prefixes at the payload boundary without exposing values', () => {
  for (const prefix of ['ghp_', 'ghs_', 'github_pat_']) {
    const boundaryToken = `${prefix}${'a'.repeat(20)}`;
    const belowBoundaryToken = `${prefix}${'a'.repeat(19)}`;
    const findings = findSecrets(`boundary=${boundaryToken}`);
    assert.deepEqual(findings.map(({ label, pattern }) => ({ label, pattern })), [
      { label: 'GitHub token', pattern: 'GitHub token format' },
    ]);
    assert.equal(JSON.stringify(findings).includes(boundaryToken), false);
    assert.deepEqual(findSecrets(`below=${belowBoundaryToken}`), []);
  }
});
