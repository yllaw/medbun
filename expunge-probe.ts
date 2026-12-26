import assert from 'node:assert/strict';
import { SQL } from 'bun';
import { request, syntheticSecret, token } from './api.ts';
import { effects, expunge, type Fixture, prepare, remove } from './expunge-fhir.ts';
import { finish, firstAttempt, type JobInfo, openQueue, pauseAfterCreates, queued } from './expunge-queue.ts';

type Handoff = { fixture: Fixture; jobs: JobInfo[] };

async function hideVersion(fixture: Fixture, queue: ReturnType<typeof openQueue>, jobs: JobInfo[]) {
  const doc = fixture.documents.find(d => d.scenario === 'transient');
  assert.ok(doc);
  const access = await token(fixture.clientId);
  const read = () => request(access, `/fhir/R4/DocumentReference/${doc.id}/_history/${doc.versionId}`);
  await using sql = new SQL(`postgres://prototype:${syntheticSecret}@postgres:5432/medplum`);
  await sql.begin(async tx => {
    await tx`CREATE TABLE "HiddenVersion" ("versionId" UUID PRIMARY KEY)`;
    await tx`INSERT INTO "HiddenVersion" VALUES (${doc.versionId})`;
    await tx`ALTER TABLE "DocumentReference_History" RENAME TO "VisibleAndHidden"`;
    await tx`CREATE VIEW "DocumentReference_History" AS SELECT * FROM "VisibleAndHidden"
      WHERE "versionId" NOT IN (SELECT "versionId" FROM "HiddenVersion")`;
  });
  assert.equal((await read()).status, 404, 'Transient lookup must fail while the version is hidden');
  const report = await firstAttempt(queue, jobs);
  await sql.begin(async tx => {
    await tx`DROP VIEW "DocumentReference_History"`;
    await tx`ALTER TABLE "VisibleAndHidden" RENAME TO "DocumentReference_History"`;
    await tx`DROP TABLE "HiddenVersion"`;
  });
  assert.equal((await read()).status, 200, 'Transient version must be readable before retry');
  return report;
}

const queue = openQueue();
try {
  const phase = Bun.argv[2];
  if (phase === 'start') {
    const fixture = await prepare();
    await pauseAfterCreates(queue);
    await remove(fixture);
    const jobs = await queued(queue, fixture);
    await expunge(fixture);
    const report = await hideVersion(fixture, queue, jobs);
    const counts = await effects(fixture);
    assert.equal(counts.transient, 0);
    console.log(JSON.stringify({ fixture, jobs, report: { ...report, effects: counts } }));
  } else {
    assert.equal(phase, 'finish');
    const { fixture, jobs }: Handoff = await Bun.file('/artifacts/pending.json').json();
    assert.ok(await queue.isPaused(), 'The new worker must inherit the paused queue');
    const report = await finish(queue, jobs);
    const counts = await effects(fixture);
    assert.equal(counts.transient, 2);
    console.log(JSON.stringify({ ...report, effects: counts }));
  }
} finally {
  await queue.disconnect();
  await queue.close();
}
