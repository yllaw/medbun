import assert from 'node:assert/strict';
import { ok, token } from './api.ts';
import { createProject, pendingTask, triggerSubscription, verifyRetryHistory, waitForTask } from './fixture.ts';

async function start() {
  const { projectId, clientId, accessToken } = await createProject();
  const marker = crypto.randomUUID();
  const patientId = await triggerSubscription(projectId, accessToken, marker, 'retry');
  const taskId = await waitForTask(accessToken, marker, 30, (bundle) => pendingTask(bundle, patientId));
  return { clientId, marker, patientId, taskId };
}

async function complete() {
  const original: Awaited<ReturnType<typeof start>> = await Bun.file('/artifacts/pending.json').json();
  const access = await token(original.clientId);
  const taskId = await waitForTask(access, original.marker, 60);
  assert.equal(taskId, original.taskId, 'Replacement completed a different Task');
  const history = await ok(access, `/fhir/R4/Task/${taskId}/_history?_count=3`);
  verifyRetryHistory(history, taskId, original.patientId);
  assert.equal(await waitForTask(access, original.marker), taskId);
  return { taskId, status: 'completed' };
}

const phase = Bun.argv[2];
assert.ok(phase === 'start' || phase === 'complete');
console.log(JSON.stringify(phase === 'start' ? await start() : await complete()));
