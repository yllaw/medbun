import assert from 'node:assert/strict';
import { join } from 'node:path';
import * as fc from 'fast-check';
import { assertObject } from './api.ts';
import { authorizationStatus, expectedStatus } from './differential-probe.ts';
import { RUNTIMES, type Runtime } from './prototype.ts';
import { testSeed } from './test-seed.ts';
import { withTestStack } from './test-stack.ts';

export async function generateCases(seed: number) {
  const scenario = fc.record({
    family: fc.stringMatching(/^[A-Za-z]{1,24}$/),
    given: fc.constantFrom('Anne-Marie', "D'Arcy", 'Renée', '李', 'A & B', 'Zoë'),
    active: fc.boolean(),
    birthDate: fc.integer({ min: 0, max: 18_262 }).map(day => new Date(day * 86_400_000).toISOString().slice(0, 10)),
    values: fc.array(fc.integer({ min: -100_000, max: 100_000 }), { minLength: 1, maxLength: 4 })
      .map(values => values.map(value => value / 100)),
  });
  return fc.sample(scenario, { seed, numRuns: 12 });
}

export type Scenario = Awaited<ReturnType<typeof generateCases>>[number];

function compareSteps(label: string, statuses: Record<string, number>, node: unknown, bun: unknown, input?: Scenario) {
  assertObject(node);
  assertObject(bun);
  for (const [name, status] of Object.entries(statuses)) {
    try {
      const expected: unknown = node[name];
      assertObject(expected);
      assert.equal(expected.status, status);
      assertObject(expected.body);
      assert.deepEqual(bun[name], expected);
    } catch (cause) {
      const detail = input ? `: ${JSON.stringify(input)}` : '';
      throw new Error(`FHIR comparison failed at ${label}, ${name}${detail}`, { cause });
    }
  }
}

export function compareResults(cases: Scenario[], node: unknown, bun: unknown) {
  assert.ok(cases.length, 'Expected at least one FHIR scenario');
  assertObject(node);
  assertObject(bun);
  assert.ok(Array.isArray(node.cases) && Array.isArray(bun.cases));
  assert.equal(node.cases.length, cases.length, 'Incomplete Node.js results');
  assert.equal(bun.cases.length, cases.length, 'Incomplete Medbun results');
  for (const [i, input] of cases.entries()) {
    compareSteps(`case ${i + 1}`, expectedStatus, node.cases[i], bun.cases[i], input);
  }
  compareSteps('authorization', authorizationStatus, node.authorization, bun.authorization);
}

if (import.meta.main) {
  console.log(`Replay with MEDBUN_TEST_SEED=${testSeed} bun differential.ts`);
  const cases = await generateCases(testSeed);
  const results: Partial<Record<Runtime, unknown>> = {};
  for (const engine of RUNTIMES) {
    await withTestStack('differential', async (directory, probe) => {
      console.log(`${engine} evidence in ${directory}`);
      await Bun.write(join(directory, 'cases.json'), JSON.stringify(cases, null, 2));
      const result = await probe(engine, 'differential-probe.ts');
      assertObject(result);
      results[engine] = result;
      await Bun.write(join(directory, 'results.json'), JSON.stringify(result.cases, null, 2));
      await Bun.write(join(directory, 'authorization.json'), JSON.stringify(result.authorization, null, 2));
    });
  }
  compareResults(cases, results.node, results.bun);
  console.log(`Node.js and Medbun matched on ${cases.length} generated FHIR scenarios, delegated access and transaction rollback.`);
}
