import assert from 'node:assert/strict';
import { join } from 'node:path';
import { assertObject } from './api.ts';
import { withTestStack } from './test-stack.ts';

const evidence = await withTestStack('rollback', async (directory, probe) => {
  for (const phase of ['baseline', 'switch', 'rollback'] as const) {
    const engine = phase === 'switch' ? 'bun' : 'node';
    console.log(`Starting ${phase} on ${engine}`);
    const result = await probe(engine, 'rollback-probe.ts', phase);
    assertObject(result);
    if (phase === 'rollback') assert.equal(result.passed, true);
    await Bun.write(join(directory, phase + '.json'), JSON.stringify(result, null, 2));
    console.log(result);
  }
});
console.log(`Rollback passed. Evidence in ${evidence}`);
