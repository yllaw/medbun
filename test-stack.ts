import assert from 'node:assert/strict';
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { ARTIFACTS, waitForHealth, type Runtime } from './prototype.ts';
import { IMAGE, NODE_IMAGE, ROOT, run } from './release.ts';

type Probe = (engine: Runtime, script: string, ...args: string[]) => Promise<unknown>;
type Worker = {
  runtime: Runtime;
  image: string;
  container: string;
  startedAt: string;
  finishedAt: string;
  exitCode: number;
};
type Stack = { workers: readonly Worker[]; redis: (...args: string[]) => string };

function imageId(image: string) {
  return run(['docker', 'image', 'inspect', '--format', '{{.Id}}', image]);
}

export async function withTestStack(
  kind: 'rollback' | 'differential' | 'replacement' | 'expunge',
  check: (directory: string, probe: Probe, stack: Stack) => Promise<void>,
  references = { node: NODE_IMAGE, bun: IMAGE },
) {
  const images = { node: imageId(references.node), bun: imageId(references.bun) };
  const project = `medbun-${kind}-${crypto.randomUUID()}`;
  const directory = join(ARTIFACTS, project);
  const binary = join(directory, 'binary');
  mkdirSync(binary, { recursive: true });
  chmodSync(binary, 0o777);
  const env = { ...Bun.env, ROLLBACK_STORAGE: binary, ROLLBACK_NODE_IMAGE: references.node, MEDBUN_IMAGE: references.bun };
  const stack = ['docker', 'compose', '-p', project, '-f', 'compose.yaml', '-f', 'compose.rollback.yaml'];
  const candidate = [...stack, '-f', 'examples/compose.medbun.yaml'];
  const service = 'medplum-server';
  const workers: Worker[] = [];

  function compose(args: string[]) {
    return run(args, undefined, env);
  }

  function redis(...args: string[]) {
    return compose([...stack, 'exec', '-T', 'redis', 'redis-cli', '-e', '--raw', ...args]);
  }

  async function probe(engine: Runtime, script: string, ...args: string[]): Promise<unknown> {
    const files = engine === 'bun' ? candidate : stack;
    compose([...files, 'up', '-d', '--no-deps', '--no-build', '--pull', 'never', '--force-recreate', service]);
    const id = compose([...files, 'ps', '-q', service]);
    assert.equal(run(['docker', 'inspect', '--format', '{{.Image}}', id]), images[engine]);
    await waitForHealth(id, engine);
    const evidence = run(['docker', 'run', '--rm', '--network', project + '-isolated',
      '--mount', `type=bind,src=${ROOT},dst=/prototype,readonly`,
      '--mount', `type=bind,src=${directory},dst=/artifacts,readonly`,
      '--entrypoint', 'bun', images.bun, `/prototype/${script}`, ...args], 120_000);
    compose([...files, 'stop', '-t', '60', service]);
    const exit = JSON.parse(run(['docker', 'inspect', '--format', '{{json .State}}', id]));
    assert.equal(exit.Status, 'exited');
    assert.equal(exit.ExitCode, 0, `${engine} stopped uncleanly`);
    assert.equal(exit.OOMKilled, false);
    workers.push({ runtime: engine, image: images[engine], container: id,
      startedAt: exit.StartedAt, finishedAt: exit.FinishedAt, exitCode: exit.ExitCode });
    return JSON.parse(evidence);
  }

  try {
    compose([...stack, 'up', '-d', '--wait', 'postgres', 'redis']);
    await check(directory, probe, { workers, redis });
  } finally {
    compose([...stack, 'down', '--volumes', '--timeout', '60']);
  }
  return directory;
}
