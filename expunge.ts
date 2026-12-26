import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertObject } from './api.ts';
import { checkLabels, IMAGE, NODE_IMAGE, run } from './release.ts';
import { platformDigest } from './resilience-report.ts';
import { withTestStack } from './test-stack.ts';

const architecture = run(['docker', 'version', '--format', '{{.Server.Arch}}']);

function pull(reference: string) {
  const index = JSON.parse(run(['docker', 'buildx', 'imagetools', 'inspect', reference, '--format', '{{json .Manifest}}'], 60_000));
  const repository = reference.split(':')[0];
  const pinned = reference.includes('@') ? reference : repository + '@' + index.digest;
  const image = repository + '@' + platformDigest(index, pinned, architecture);
  run(['docker', 'pull', '--quiet', image], 180_000);
  return image;
}

function summarize(phase: string, report: unknown) {
  assertObject(report);
  const { jobs, effects, delayed, failed } = report;
  assert.ok(Array.isArray(jobs) && jobs.length === 6);
  assertObject(effects);
  const rows = [`**${phase}** · ${delayed} delayed, ${failed} failed jobs in Redis`, '',
    '| History | Job IDs | Attempts per job | State | Delete Tasks |', '| --- | --- | --- | --- | ---: |'];
  for (const name of ['retained', 'expunged', 'transient']) {
    const pair: Record<string, unknown>[] = jobs.filter(j => j.scenario === name);
    assert.equal(pair.length, 2);
    const [a, b] = pair;
    assert.equal(a.state, b.state);
    rows.push(`| ${name} | ${a.id}, ${b.id} | ${a.attempts}, ${b.attempts} | ${a.state} | ${effects[name]} |`);
  }
  return rows.join('\n');
}

const images = { bun: pull('ghcr.io/yllaw/' + IMAGE), node: pull(NODE_IMAGE) };
checkLabels(JSON.parse(run(['docker', 'image', 'inspect', '--format', '{{json .Config.Labels}}', images.bun])));
const summary = [`## Delete subscriptions on Linux ${architecture}`, `Bun \`${images.bun}\``, `Node \`${images.node}\``,
  'The probe promotes delayed retries after replacement. Attempts include the first delivery.'];
for (const [from, to] of [['bun', 'bun'], ['bun', 'node'], ['node', 'node']] as const) {
  await withTestStack('expunge', async (directory, probe, { workers }) => {
    console.log('Testing delete delivery on', from, 'to', to, directory);
    const pending = await probe(from, 'expunge-probe.ts', 'start');
    assertObject(pending);
    await Bun.write(join(directory, 'pending.json'), JSON.stringify(pending, null, 2));
    const final = await probe(to, 'expunge-probe.ts', 'finish');
    const [first, second] = workers;
    assert.notEqual(first.container, second.container);
    assert.ok(Date.parse(first.finishedAt) <= Date.parse(second.startedAt), 'Worker lifetimes overlapped');
    const result = { architecture, images, workers, initial: pending.report, final };
    await Bun.write(join(directory, 'result.json'), JSON.stringify(result, null, 2));
    summary.push(`### ${from} → ${to}`, summarize('Before replacement', pending.report), summarize('Final', final));
  }, images);
}
const markdown = summary.join('\n\n') + '\n';
console.log(markdown);
if (Bun.env.GITHUB_STEP_SUMMARY) appendFileSync(Bun.env.GITHUB_STEP_SUMMARY, markdown);
