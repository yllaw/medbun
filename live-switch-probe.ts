import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { assertObject, baseUrl, entries, ok, resourceId, token } from './api.ts';
import { verifyBinaryResponse } from './binary.ts';
import { openQueue } from './expunge-queue.ts';
import { createProject, subscribeBot } from './fixture.ts';
import type { Attempt, Finished, Request } from './live-switch-report.ts';
import { reconcileWrites, system } from './resilience-writes.ts';

const taskBot = `exports.handler = async function (medplum, event) {
  return medplum.createResource({
    resourceType: 'Task', status: 'completed', intent: 'order', identifier: event.input.identifier,
    description: require('node:os').hostname()
  });
};`;

const slowBot = `exports.handler = async function (medplum, event) {
  const { seconds, stoppingWorkers } = JSON.parse(event.input.payload[0].contentString);
  const [identifier] = event.input.identifier;
  const worker = require('node:os').hostname();
  const rerun = await medplum.searchOne('Task', { identifier: identifier.system + '|' + identifier.value });
  const accepted = rerun || stoppingWorkers.includes(worker);
  const task = await medplum.createResource({
    resourceType: 'Task', status: accepted ? 'in-progress' : 'rejected', intent: 'order', identifier: [identifier],
    authoredOn: new Date().toISOString(), description: worker
  });
  if (!accepted) return task;
  await require('node:timers/promises').setTimeout(seconds * 1000);
  return medplum.updateResource({ ...task, status: 'completed' });
};`;

export type Started = { marker: string; seconds: number };

async function until(timeoutSeconds: number, done: () => Promise<boolean>) {
  const deadline = performance.now() + timeoutSeconds * 1000;
  while (performance.now() < deadline) {
    if (await done()) return true;
    await Bun.sleep(100);
  }
  return false;
}

async function access() {
  const { clientId } = await Bun.file('/scenario/fixture.json').json();
  return token(clientId);
}

async function attempts(accessToken: string, value: string): Promise<Attempt[]> {
  const query = new URLSearchParams({ identifier: `${system}|${value}`, _count: '20' });
  const bundle = await ok(accessToken, '/fhir/R4/Task?' + query);
  return entries({ entry: [], ...bundle }).map(entry => {
    assertObject(entry);
    const { resource } = entry;
    assertObject(resource);
    const { status, description, authoredOn } = resource;
    assert.ok(typeof status === 'string' && typeof description === 'string');
    return { worker: description, status, at: Date.parse(String(authoredOn)) };
  }).sort((a, b) => a.at - b.at);
}

async function openQueues() {
  const subscriptions = openQueue();
  const keys: string[] = await subscriptions.redis.send('KEYS', ['bull:*:meta']);
  const names = keys.map(key => key.split(':')[1]);
  assert.ok(names.includes(subscriptions.name), 'Medplum queues are missing from Redis');
  return [subscriptions, ...names.filter(name => name !== subscriptions.name).map(openQueue)];
}
type Queues = Awaited<ReturnType<typeof openQueues>>;

async function total(queues: Queues, ...types: Parameters<Queues[number]['getJobCountByTypes']>) {
  const counts = await Promise.all(queues.map(queue => queue.getJobCountByTypes(...types)));
  return counts.reduce((sum, count) => sum + count, 0);
}

async function pause(queues: Queues) {
  await Promise.all(queues.map(queue => queue.pause()));
  assert.ok(await until(180, async () => await total(queues, 'active') === 0), 'Active jobs outlasted the pause');
  return queues.map(queue => queue.name);
}

async function resume(queues: Queues) {
  const backlog = await total(queues, 'waiting', 'prioritized');
  await Promise.all(queues.map(queue => queue.resume()));
  return backlog;
}

async function unfinished(queues: Queues) {
  await until(120, async () =>
    await total(queues, 'waiting', 'prioritized', 'active', 'delayed', 'waiting-children') === 0);
  const result: Finished['unfinished'] = {};
  for (const queue of queues) {
    const { completed: _, ...counts } = await queue.getJobCounts();
    const remaining = Object.entries(counts).filter(([, count]) => count);
    if (remaining.length) result[queue.name] = Object.fromEntries(remaining);
  }
  return result;
}

async function startSlowJob(accessToken: string, stoppingWorkers: string[], seconds: number): Promise<Started> {
  for (let tries = 0; tries < 100; tries++) {
    const marker = crypto.randomUUID();
    await ok(accessToken, '/fhir/R4/Communication', { body: {
      resourceType: 'Communication', status: 'in-progress', identifier: [{ system, value: marker }],
      payload: [{ contentString: JSON.stringify({ seconds, stoppingWorkers }) }],
    } });
    let attempt: Attempt | undefined;
    await until(15, async () => {
      [attempt] = await attempts(accessToken, marker);
      return !!attempt;
    });
    assert.ok(attempt, 'Slow job never started');
    if (attempt.status === 'in-progress') return { marker, seconds };
  }
  throw new Error(`No slow job started on ${stoppingWorkers.join(' or ')}`);
}

async function startSlowJobs(stoppingWorkers: string[], durations: number[]) {
  const accessToken = await access();
  const started: Started[] = [];
  for (const seconds of durations) started.push(await startSlowJob(accessToken, stoppingWorkers, seconds));
  return started;
}

async function waitForSlowJobs(markers: string[]) {
  const accessToken = await access();
  const completed = await until(200, async () => {
    const jobs = await Promise.all(markers.map(marker => attempts(accessToken, marker)));
    return jobs.every(job => job.some(attempt => attempt.status === 'completed'));
  });
  return { completed };
}

async function countJobs(accessToken: string, values: string[]) {
  const jobs: Finished['jobs'] = { completed: 0, lost: 0, duplicated: 0, workers: {} };
  for (const value of values) {
    const completed = (await attempts(accessToken, value)).filter(task => task.status === 'completed');
    if (!completed.length) jobs.lost++;
    else if (completed.length > 1) jobs.duplicated++;
    else jobs.completed++;
    for (const { worker } of completed) jobs.workers[worker] = (jobs.workers[worker] ?? 0) + 1;
  }
  return jobs;
}

async function traffic() {
  const { projectId, clientId, accessToken } = await createProject();
  await subscribeBot(projectId, accessToken, 'Patient', taskBot);
  await subscribeBot(projectId, accessToken, 'Communication', slowBot);
  const requests: Request[] = [];
  const committed = new Map<string, string>();
  const ambiguous = new Set<string>();
  const stop = Bun.file('/scenario/stop.json');

  async function send(path: string, init: RequestInit = {}) {
    const response = await fetch(`${baseUrl}/fhir/R4/${path}`, {
      ...init, keepalive: false, signal: AbortSignal.timeout(10_000),
      headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/fhir+json', ...init.headers },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response;
  }

  async function measure<T>(operation: string, work: () => Promise<T>) {
    const at = Date.now();
    const before = performance.now();
    let error: string | undefined;
    try {
      return await work();
    } catch (cause) {
      error = String(cause);
    } finally {
      requests.push({ operation, at, ms: performance.now() - before, error });
    }
  }

  async function create(value: string) {
    ambiguous.add(value);
    const response = await send('Patient', {
      method: 'POST', body: JSON.stringify({ resourceType: 'Patient', identifier: [{ system, value }] }),
    });
    const id = resourceId(await response.json());
    ambiguous.delete(value);
    committed.set(value, id);
    return id;
  }

  async function read(id: string) {
    assert.equal(resourceId(await (await send('Patient/' + id)).json()), id);
  }

  async function search(value: string, id: string) {
    const bundle = await (await send(`Patient?identifier=${system}|${value}`)).json();
    assert.deepEqual(entries(bundle).map(entry => {
      assertObject(entry);
      return resourceId(entry.resource);
    }), [id]);
  }

  async function upload() {
    const bytes = randomBytes(64 * 1024);
    const response = await send('Binary', { method: 'POST', body: bytes, headers: { 'content-type': 'application/octet-stream' } });
    return { id: resourceId(await response.json()), size: bytes.length, sha256: Bun.CryptoHasher.hash('sha256', bytes, 'hex') };
  }

  async function client(index: number) {
    await Bun.sleep(index * 50);
    let next = performance.now();
    async function step<T>(operation: string, work: () => Promise<T>) {
      const result = await measure(operation, work);
      next = Math.max(next + 200, performance.now());
      await Bun.sleep(next - performance.now());
      return result;
    }
    while (!await stop.exists()) {
      const value = crypto.randomUUID();
      const id = await step('create', () => create(value));
      if (id) {
        await step('read', () => read(id));
        await step('search', () => search(value, id));
      }
      const file = await step('upload', upload);
      if (file) {
        await step('download', async () =>
          verifyBinaryResponse(await send('Binary/' + file.id, { headers: { accept: 'application/octet-stream' } }), file));
      }
    }
  }

  await Bun.write('/scenario/fixture.json', JSON.stringify({ clientId }));
  await Promise.all(Array.from({ length: 4 }, (_, index) => client(index)));

  const remaining = await withQueues(unfinished);
  const patients = await reconcileWrites(committed, ambiguous, value =>
    ok(accessToken, '/fhir/R4/Patient?' + new URLSearchParams({ identifier: `${system}|${value}`, _count: '2' })))
    .catch(cause => ({ error: String(cause) }));
  const jobs = await countJobs(accessToken, [...committed.keys()]);
  const started: Started[] = await stop.json();
  const slowJobs = await Promise.all(started.map(async ({ marker, seconds }) => ({
    marker, seconds, attempts: await attempts(accessToken, marker),
  })));
  const result: Finished = { requests, slowJobs, patients, jobs, unfinished: remaining };
  await Bun.write('/scenario/finished.json', JSON.stringify(result));
}

async function withQueues<T>(work: (queues: Queues) => Promise<T>) {
  const queues = await openQueues();
  try {
    return await work(queues);
  } finally {
    for (const queue of queues) {
      await queue.disconnect();
      await queue.close();
    }
  }
}

const [action, first, ...rest] = Bun.argv.slice(2);
switch (action) {
  case 'traffic': await traffic(); break;
  case 'pause': console.log(JSON.stringify(await withQueues(pause))); break;
  case 'resume': console.log(JSON.stringify(await withQueues(resume))); break;
  case 'slow': console.log(JSON.stringify(await startSlowJobs(first.split(','), rest.map(Number)))); break;
  case 'wait': console.log(JSON.stringify(await waitForSlowJobs([first, ...rest]))); break;
  default: throw new Error('Expected traffic, pause, resume, slow, or wait');
}
