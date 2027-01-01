import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Started } from './live-switch-probe.ts';
import { buildReport, type Finished, type Leg, type Mode } from './live-switch-report.ts';
import { ARTIFACTS, type Runtime, waitForHealth } from './prototype.ts';
import { checkLabels, IMAGE, NODE_IMAGE, run } from './release.ts';
import { writeSharedConfig } from './shared-config.ts';

const workers = { node: ['node-a', 'node-b'], bun: ['bun-a', 'bun-b'] } as const;
type Worker = typeof workers[Runtime][number];
// One job outlasts Medplum's 30 second shutdown setting. The other also outlasts the 60 second container grace period.
const slowJobSeconds = ['45', '75'];

function inspectImage(reference: string) {
  return JSON.parse(run(['docker', 'image', 'inspect', '--format', '{{json .}}', reference]));
}

const medbun = inspectImage(IMAGE);
checkLabels(medbun.Config.Labels);
const images = { node: inspectImage(NODE_IMAGE).Id, bun: medbun.Id };
const name = 'medbun-live-switch-' + crypto.randomUUID();
const directory = join(ARTIFACTS, name);

async function rehearse(mode: Mode) {
  const project = `${name}-${mode}`;
  const scenario = join(directory, mode);
  const env = { ...Bun.env, MEDBUN_IMAGE: IMAGE, NODE_IMAGE, DISTRIBUTED_DIR: scenario };
  const legs: Leg[] = [];
  const slowJobs: Started[] = [];

  function compose(...args: string[]) {
    return run(['docker', 'compose', '-p', project, '-f', 'compose.yaml', '-f', 'compose.distributed.yaml',
      '-f', 'compose.live-switch.yaml', ...args], 330_000, env);
  }

  function container(service: string) {
    const id = compose('ps', '-aq', service);
    assert.match(id, /^[0-9a-f]{64}$/);
    return id;
  }

  function probe<T>(...args: string[]): T {
    return JSON.parse(compose('exec', '-T', 'traffic', 'bun', '/prototype/live-switch-probe.ts', ...args));
  }

  function balancer(command: string) {
    return compose('exec', '-T', 'balancer', 'sh', '-c', `echo '${command}' | nc 127.0.0.1 9999`);
  }

  async function waitForBackends(names: readonly Worker[], column: 'status' | 'scur', value: string) {
    const deadline = performance.now() + 60_000;
    while (performance.now() < deadline) {
      const [header, ...rows] = balancer('show stat workers 4 -1').split('\n').map(line => line.split(','));
      const matching = rows.filter(row => row[header.indexOf(column)] === value).map(row => row[header.indexOf('svname')]);
      if (names.every(worker => matching.includes(worker))) return;
      await Bun.sleep(250);
    }
    throw new Error(`Balancer never reported ${column} ${value} for ${names.join(' and ')}`);
  }

  function setState(names: readonly Worker[], state: 'ready' | 'drain') {
    for (const worker of names) assert.equal(balancer(`set server workers/${worker} state ${state}`), '');
  }

  async function start(runtime: Runtime, names: readonly Worker[]) {
    setState(names, 'ready');
    compose('up', '-d', '--no-deps', '--force-recreate', ...names);
    for (const worker of names) {
      const id = container(worker);
      assert.equal(run(['docker', 'inspect', '--format', '{{.Image}}', id]), images[runtime]);
      await waitForHealth(id, runtime);
    }
    await waitForBackends(names, 'status', 'UP');
  }

  function stop(names: readonly Worker[]): Leg['stops'] {
    const before = Date.now();
    compose('stop', ...names);
    return names.map(worker => {
      const state = JSON.parse(run(['docker', 'inspect', '--format', '{{json .State}}', container(worker)]));
      assert.equal(state.Status, 'exited');
      return { worker, seconds: (Date.parse(state.FinishedAt) - before) / 1000, exitCode: state.ExitCode, oomKilled: state.OOMKilled };
    });
  }

  async function replace(from: Runtime, to: Runtime) {
    const leg: Leg = { from, to, steps: {}, markers: [], stops: [] };
    legs.push(leg);
    const mark = (step: string) => leg.steps[step] = Date.now();
    const old = workers[from];
    mark('started');
    await start(to, workers[to]);
    mark('shared');
    await Bun.sleep(5000);
    const started = probe<Started[]>('slow', old.join(), ...slowJobSeconds);
    slowJobs.push(...started);
    leg.markers = started.map(job => job.marker);
    const pausedAt = mark('slowJobsStarted');
    const queues = mode === 'paused' ? probe<string[]>('pause') : undefined;
    if (queues) mark('activeJobsFinished');
    setState(old, 'drain');
    await waitForBackends(old, 'scur', '0');
    mark('drained');
    leg.stops = stop(old);
    mark('stopped');
    if (queues) {
      const backlog = probe<number>('resume');
      leg.paused = { seconds: (mark('resumed') - pausedAt) / 1000, queues, backlog };
    }
    probe('wait', ...leg.markers);
    await Bun.sleep(5000);
    mark('finished');
    console.log(`${mode}: replaced ${from} with ${to}`);
  }

  async function finishTraffic(): Promise<Finished> {
    await Bun.write(join(scenario, 'stop.json'), JSON.stringify(slowJobs));
    assert.equal(run(['docker', 'wait', container('traffic')], 600_000), '0', 'Traffic client failed');
    return Bun.file(join(scenario, 'finished.json')).json();
  }

  mkdirSync(scenario, { recursive: true });
  chmodSync(scenario, 0o777);
  try {
    console.log(`Running Compose project ${project}`);
    // A stopping worker closes its own port before its jobs finish, so Bots reach the API through the balancer.
    await writeSharedConfig(scenario, { vmContextBaseUrl: 'http://balancer:8103/' });
    compose('up', '-d', '--wait', 'postgres', 'redis', 'storage', 'balancer');
    for (const worker of workers.node) await start('node', [worker]);
    compose('up', '-d', '--no-deps', 'traffic');
    const deadline = performance.now() + 60_000;
    while (!await Bun.file(join(scenario, 'fixture.json')).exists()) {
      assert.ok(performance.now() < deadline, 'Traffic never started');
      await Bun.sleep(250);
    }

    let interruption: string | undefined;
    try {
      await replace('node', 'bun');
      await replace('bun', 'node');
    } catch (cause) {
      interruption = String(cause);
    }
    const report = buildReport(mode, legs, await finishTraffic());
    if (interruption) report.problems.push(interruption);
    if (report.problems.length) console.log(compose('logs', '--tail', '40', ...Object.values(workers).flat()));
    await Bun.write(join(directory, mode + '.json'), JSON.stringify({ architecture: medbun.Architecture, images, ...report }, null, 2));
    return report;
  } finally {
    try {
      compose('down', '--volumes', '--timeout', '5');
    } finally {
      rmSync(scenario, { recursive: true, force: true });
    }
  }
}

function summarize({ mode, problems, traffic, jobs, legs }: Awaited<ReturnType<typeof rehearse>>) {
  const requests = (t: typeof traffic) => `${t.requests} requests, ${t.failures} failed, longest gap ${t.longestGap.ms} ms at ${t.longestGap.at} s`;
  console.log(`\nQueues ${mode}: ${requests(traffic)}. Jobs: ${jobs.completed} completed, ${jobs.lost} lost, ${jobs.duplicated} duplicated`);
  for (const leg of legs) {
    console.log(`  ${leg.from} to ${leg.to}: ${requests(leg.traffic)}`);
    if (leg.paused) console.log(`    Paused ${leg.paused.queues.length} queues for ${leg.paused.seconds} s with ${leg.paused.backlog} jobs waiting`);
    for (const stop of leg.stops) console.log(`    ${stop.worker} exited ${stop.exitCode} after ${stop.seconds} s`);
    for (const { seconds, attempts } of leg.slowJobs) {
      console.log(`    ${seconds} s job: ` + attempts.map(a => `${a.status} on ${a.worker}`).join(', then '));
    }
  }
  for (const problem of problems) console.log('  Problem: ' + problem);
}

const reports = [await rehearse('running'), await rehearse('paused')];
reports.forEach(summarize);
console.log('\nEvidence in ' + directory);
assert.ok(reports.every(report => !report.problems.length), 'Live switch rehearsal failed');
console.log('Live switch rehearsal passed.');
