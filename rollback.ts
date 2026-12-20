import assert from 'node:assert/strict';
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { ARTIFACTS, waitForHealth } from './prototype.ts';
import { IMAGE, NODE_IMAGE, ROOT, run } from './release.ts';

const project = `medbun-rollback-${crypto.randomUUID()}`;
const directory = join(ARTIFACTS, project);
const binary = join(directory, 'binary');
mkdirSync(binary, { recursive: true });
chmodSync(binary, 0o777);
const env = { ...Bun.env, ROLLBACK_STORAGE: binary, ROLLBACK_NODE_IMAGE: NODE_IMAGE, MEDBUN_IMAGE: IMAGE };
const stack = ['docker', 'compose', '-p', project, '-f', 'compose.yaml', '-f', 'compose.rollback.yaml'];
const candidate = [...stack, '-f', 'examples/compose.medbun.yaml'];
const service = 'medplum-server';

function compose(args: string[]) {
  return run(args, undefined, env);
}

function imageId(image: string) {
  return run(['docker', 'image', 'inspect', '--format', '{{.Id}}', image]);
}

const nodeId = imageId(NODE_IMAGE);
const bunId = imageId(IMAGE);
try {
  compose([...stack, 'up', '-d', '--wait', 'postgres', 'redis']);
  for (const phase of ['baseline', 'switch', 'rollback'] as const) {
    const files = phase === 'switch' ? candidate : stack;
    const engine = phase === 'switch' ? 'bun' : 'node';
    console.log(`Starting ${phase} on ${engine}`);
    compose([...files, 'up', '-d', '--no-deps', '--no-build', '--pull', 'never', service]);
    const id = compose([...files, 'ps', '-q', service]);
    assert.equal(run(['docker', 'inspect', '--format', '{{.Image}}', id]), engine === 'bun' ? bunId : nodeId);
    await waitForHealth(id, engine);
    const evidence = run(['docker', 'run', '--rm', '--network', project + '-isolated',
      '--mount', `type=bind,src=${ROOT},dst=/prototype,readonly`,
      '--mount', `type=bind,src=${directory},dst=/artifacts,readonly`,
      '--entrypoint', 'bun', IMAGE, '/prototype/rollback-probe.ts', phase], 120_000);
    const result = JSON.parse(evidence);
    if (phase === 'rollback') assert.equal(result.passed, true);
    await Bun.write(join(directory, phase + '.json'), JSON.stringify(result, null, 2));
    console.log(result);
    compose([...files, 'stop', '-t', '60', service]);
    const exit = JSON.parse(run(['docker', 'inspect', '--format', '{{json .State}}', id]));
    assert.equal(exit.ExitCode, 0, `${engine} stopped uncleanly`);
    assert.equal(exit.OOMKilled, false);
  }
} finally {
  compose([...stack, 'down', '--volumes', '--timeout', '60']);
}
console.log(`Rollback passed. Evidence in ${directory}`);
