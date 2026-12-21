import { expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { MEDPLUM_VERSION, NODE_IMAGE } from './release.ts';
import { syntheticProject } from './synthetic.ts';

test('synthetic runs have their own database, Binary files, internal network and app with no published ports', () => {
  function render() {
    const { directory, project, flags, env } = syntheticProject();
    try {
      const result = Bun.spawnSync(['docker', 'compose', ...flags, 'config', '--format', 'json'], { cwd: directory, env });
      expect(result.success).toBeTrue();
      const stack = JSON.parse(result.stdout.toString());
      expect(stack.name).toBe(project);
      expect(stack.networks.isolated).toMatchObject({ internal: true, name: project + '-isolated' });
      expect(stack.volumes.database.name).toBe(project + '_database');
      expect(stack.services['medplum-app'].image).toBe('medplum/medplum-app:' + MEDPLUM_VERSION);
      const server = stack.services['medplum-server'];
      expect(server.image).toBe(NODE_IMAGE);
      expect(server.healthcheck.test.slice(0, 2)).toEqual(['CMD', 'node']);
      expect(server.volumes).toContainEqual(expect.objectContaining({
        target: '/tmp/prototype-binary', source: join(directory, 'binary'),
      }));
      for (const service of Object.values<{ networks: object; ports?: unknown }>(stack.services)) {
        expect(Object.keys(service.networks)).toEqual(['isolated']);
        expect(service.ports).toBeUndefined();
      }
      return project;
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
  expect(render()).not.toBe(render());
});
