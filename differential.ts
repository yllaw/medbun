import assert from 'node:assert/strict';
import { join } from 'node:path';
import * as fc from 'fast-check';
import { assertObject } from './api.ts';
import { expectedStatus } from './differential-probe.ts';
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

export function compareResults(cases: Scenario[], node: unknown, bun: unknown) {
  assert.ok(cases.length, 'Expected at least one FHIR scenario');
  assert.ok(Array.isArray(node) && Array.isArray(bun));
  assert.equal(node.length, cases.length, 'Incomplete Node.js results');
  assert.equal(bun.length, cases.length, 'Incomplete Medbun results');
  for (const [i, input] of cases.entries()) {
    const reference: unknown = node[i];
    const candidate: unknown = bun[i];
    assertObject(reference);
    assertObject(candidate);
    for (const [name, status] of Object.entries(expectedStatus)) {
      try {
        const expected: unknown = reference[name];
        assertObject(expected);
        assert.equal(expected.status, status);
        assertObject(expected.body);
        assert.deepEqual(candidate[name], expected);
      } catch (cause) {
        throw new Error(`FHIR comparison failed at case ${i + 1}, ${name}: ${JSON.stringify(input)}`, { cause });
      }
    }
  }
}

if (import.meta.main) {
  console.log(`Replay with MEDBUN_TEST_SEED=${testSeed} bun differential.ts`);
  const cases = await generateCases(testSeed);
  const results: Partial<Record<Runtime, unknown>> = {};
  for (const engine of RUNTIMES) {
    await withTestStack('differential', async (directory, probe) => {
      console.log(`${engine} evidence in ${directory}`);
      await Bun.write(join(directory, 'cases.json'), JSON.stringify(cases, null, 2));
      results[engine] = await probe(engine, 'differential-probe.ts');
      await Bun.write(join(directory, 'results.json'), JSON.stringify(results[engine], null, 2));
    });
  }
  compareResults(cases, results.node, results.bun);
  console.log(`Node.js and Medbun matched on ${cases.length} generated FHIR scenarios.`);
}
