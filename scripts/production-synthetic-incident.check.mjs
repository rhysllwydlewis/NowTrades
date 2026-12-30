import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import incident from './production-synthetic-incident.js';

const { publishProbeOutcome, updateProductionIncident } = incident;
const checker = fileURLToPath(new URL('./production-synthetic-check.mjs', import.meta.url));
const title = '[automation] Production synthetic checks failing';
const marker = '<!-- nowtrades-production-synthetics -->';
const legacy = '<!-- eventflow-production-synthetics -->';
const bot = { login: 'github-actions[bot]' };
const context = {
  repo: { owner: 'fixture', repo: 'test' },
  serverUrl: 'https://example.invalid',
  runId: 17,
};

async function workspace(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'nowtrades-synthetic-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

// Deliberately in-memory: no token, HTTP client, repository or notification recipient.
function receiver(initial = []) {
  const tickets = initial;
  const writes = [];
  let reads = 0;
  const api = {
    listForRepo: () => assert.fail('Pagination must be used'),
    async create(input) {
      const ticket = { ...input, user: bot, state: 'open', number: tickets.length + 1 };
      tickets.push(ticket);
      writes.push(['create', ticket.number]);
    },
    async createComment({ issue_number: number, body }) {
      assert.ok(body.includes('/actions/runs/'));
      writes.push(['comment', number]);
    },
    async update({ issue_number: number, state, state_reason: reason }) {
      assert.equal(reason, 'completed');
      tickets.find(row => row.number === number).state = state;
      writes.push([state, number]);
    },
  };
  const github = {
    rest: { issues: api },
    async paginate(method, options) {
      reads++;
      assert.equal(method, api.listForRepo);
      assert.deepEqual(options, { ...context.repo, state: 'open', per_page: 100 });
      return tickets.filter(row => row.state === 'open');
    },
  };
  return { github, tickets, writes, reads: () => reads };
}

test('a complete sample exports only its status; an empty or partial result exports nothing', async t => {
  const dir = await workspace(t);
  const output = path.join(dir, 'output');
  assert.equal(await publishProbeOutcome({ total: 2, passed: 1, failed: 1 }, output), 'failed');
  assert.equal(await publishProbeOutcome({ total: 2, passed: 2, failed: 0 }, output), 'passed');
  for (const report of [
    { total: 0, passed: 0, failed: 0 },
    { total: 3, passed: 1, failed: 0 },
    { total: 3, passed: 4, failed: -1 },
    { total: 3, failed: 0 },
  ]) {
    await assert.rejects(publishProbeOutcome(report, output), /Incomplete/);
  }
  assert.equal(await readFile(output, 'utf8'), 'probe_outcome=failed\nprobe_outcome=passed\n');
});

test('the real checker signals 503, missing evidence and recovery to an offline receiver', async t => {
  const dir = await workspace(t);
  const output = path.join(dir, 'output');
  const fixture = fileURLToPath(
    new URL('../tests/fixtures/production-synthetic-offline-fetch.mjs', import.meta.url)
  );
  const args = ['--import', fixture, checker];
  const run = (cwd, ready) =>
    spawnSync(process.execPath, args, {
      cwd,
      env: { GITHUB_OUTPUT: output, SAMPLE_READY: ready ? 'yes' : 'no' },
      encoding: 'utf8',
    });
  const signal = async () => (await readFile(output, 'utf8')).trim().replace(/^probe_outcome=/, '');
  const reportPath = path.join(dir, 'reports/synthetics/production-synthetics.json');
  const sink = receiver();

  const failed = run(dir, false);
  assert.equal(failed.status, 1, failed.stderr);
  const report = JSON.parse(await readFile(reportPath, 'utf8'));
  assert.equal(report.failed, 1);
  assert.ok(
    report.results.some(row => row.name === 'application readiness' && row.outcome === 'http_error')
  );
  assert.equal(await updateProductionIncident(sink.github, context, await signal()), 'opened');

  const other = await workspace(t);
  await writeFile(path.join(other, 'reports'), 'not a report directory');
  await writeFile(output, '');
  const incomplete = run(other, true);
  assert.equal(incomplete.status, 1, incomplete.stderr);
  assert.equal(await updateProductionIncident(sink.github, context, await signal()), 'no-sample');
  assert.equal(sink.tickets[0].state, 'open');

  const passed = run(dir, true);
  assert.equal(passed.status, 0, passed.stderr || passed.stdout);
  const recovered = JSON.parse(await readFile(reportPath, 'utf8'));
  assert.equal(recovered.passed, recovered.total);
  assert.ok(recovered.total > 0);
  assert.equal(await updateProductionIncident(sink.github, context, await signal()), 'closed');
  assert.deepEqual(sink.writes, [
    ['create', 1],
    ['comment', 1],
    ['closed', 1],
  ]);
});

test('incident lifecycle: first failure, repeat failure, no sample, verified recovery, fresh incident', async () => {
  const sink = receiver();
  const run = outcome => updateProductionIncident(sink.github, context, outcome);
  assert.equal(await run('failed'), 'opened');
  assert.equal(await run('failed'), 'updated');
  assert.equal(await run(''), 'no-sample');
  assert.equal(await run('cancelled'), 'no-sample');
  assert.equal(sink.reads(), 2);
  assert.equal(sink.tickets[0].state, 'open');
  assert.equal(await run('passed'), 'closed');
  assert.equal(await run('passed'), 'healthy');
  assert.equal(await run('failed'), 'opened');
  assert.deepEqual(sink.writes, [
    ['create', 1],
    ['comment', 1],
    ['comment', 1],
    ['closed', 1],
    ['create', 2],
  ]);
});

test('only owned issues are changed; the previous bot-created monitor issue is retained', async () => {
  const tickets = [
    { title, body: marker, user: { login: 'maintainer' } },
    { title, body: 'A separately tracked task', user: bot },
    { title, body: marker, user: bot, pull_request: {} },
    { title, body: 'A separate report quoting ' + legacy, user: bot },
    { title: 'Unrelated', body: legacy, user: bot },
    { title, body: legacy + '\r\nOriginal incident text', user: bot },
  ].map((row, i) => ({ state: 'open', number: i + 1, ...row }));
  const sink = receiver(tickets);
  assert.equal(await updateProductionIncident(sink.github, context, 'failed'), 'updated');
  assert.equal(await updateProductionIncident(sink.github, context, 'passed'), 'closed');
  assert.deepEqual(sink.writes, [
    ['comment', 6],
    ['comment', 6],
    ['closed', 6],
  ]);
  assert.equal(tickets.filter(row => row.state === 'open').length, 5);
});

test('workflow sync is gated on the probe output, not overall job or artifact status', async () => {
  const workflow = await readFile(
    new URL('../.github/workflows/production-synthetics.yml', import.meta.url),
    'utf8'
  );
  const recorder = workflow.split('      - name: Record completed production sample\n')[1];
  assert.ok(recorder);
  assert.match(
    recorder,
    /!cancelled\(\) && \(steps\.probe\.outputs\.probe_outcome == 'passed' \|\| steps\.probe\.outputs\.probe_outcome == 'failed'\)/
  );
  assert.ok(recorder.includes('PROBE_OUTCOME: ${{ steps.probe.outputs.probe_outcome }}'));
  assert.ok(workflow.includes('No complete production sample. Site status is unknown'));
});
