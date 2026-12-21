import { expect, test } from 'bun:test';
import { completedTask } from './fixture.ts';
import { IMAGE, NODE_IMAGE } from './release.ts';

test('a subscription must produce one completed task', () => {
  const task = { resource: { resourceType: 'Task', status: 'completed', id: 'first' } };
  expect(completedTask({ entry: [] })).toBeUndefined();
  expect(completedTask({ total: 0 })).toBeUndefined();
  expect(completedTask({ entry: [task] })).toBe('first');
  expect(completedTask({ total: 1, entry: [task] })).toBe('first');
  expect(() => completedTask({ entry: [task, task] })).toThrow('duplicate');
  expect(() => completedTask({ total: 2, entry: [task] })).toThrow('duplicate');
  expect(() => completedTask({ entry: [{ resource: { ...task.resource, status: 'failed' } }] })).toThrow();
});

test('the rehearsal isolates storage and changes only the server image, pull policy and health check', () => {
  function render(project: string, override: boolean) {
    const result = Bun.spawnSync(['docker', 'compose', '-p', project, '-f', 'compose.yaml', '-f', 'compose.rollback.yaml',
      ...(override ? ['-f', 'examples/compose.medbun.yaml'] : []), 'config', '--format', 'json'], {
      env: { ...Bun.env, ROLLBACK_NODE_IMAGE: NODE_IMAGE, MEDBUN_IMAGE: IMAGE, ROLLBACK_STORAGE: '/tmp/' + project },
    });
    expect(result.success, result.stderr.toString()).toBeTrue();
    return JSON.parse(result.stdout.toString());
  }
  const original = render('rehearsal-a', false);
  const second = render('rehearsal-b', false);
  expect(original.networks.isolated.internal).toBeTrue();
  expect(original.networks.isolated.name).toBe('rehearsal-a-isolated');
  expect(original.volumes.database.name).not.toBe(second.volumes.database.name);
  const server = original.services['medplum-server'];
  expect(server.image).toBe(NODE_IMAGE);
  expect(server.volumes).toContainEqual(expect.objectContaining({ target: '/tmp/prototype-binary', source: '/tmp/rehearsal-a' }));
  Object.assign(server, { image: IMAGE, pull_policy: 'never', healthcheck: {
    test: ['CMD', 'bun', '-e', expect.stringContaining('127.0.0.1:8103/healthcheck')],
    interval: '5s', timeout: '5s', retries: 12, start_period: '1m0s',
  } });
  expect(render('rehearsal-a', true)).toEqual(original);
});
