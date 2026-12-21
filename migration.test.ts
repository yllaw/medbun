import { expect, test } from 'bun:test';

const base = {
  services: {
    'medplum-server': {
      image: 'medplum/medplum-server:5.3.1',
      command: ['env'],
      environment: { MEDPLUM_BINARY_STORAGE: 'file:/files/' },
      volumes: ['files:/files'],
      ports: ['8103:8103'],
    },
    postgres: { image: 'postgres:16' },
  },
  volumes: { files: {} },
};

function render(image?: string) {
  const override = image === undefined ? [] : ['-f', 'examples/compose.medbun.yaml'];
  return Bun.spawnSync(
    ['docker', 'compose', '-p', 'migration-test', '-f', '-', ...override, 'config', '--format', 'json'],
    {
      cwd: import.meta.dir,
      stdin: Buffer.from(JSON.stringify(base)),
      env: { ...Bun.env, MEDBUN_IMAGE: image ?? '' },
    },
  );
}

test('the migration override changes only the server image, pull policy and runtime probe', () => {
  const original = render();
  expect(original.success, original.stderr.toString()).toBeTrue();
  const expected = JSON.parse(original.stdout.toString());
  const image = 'medbun:local';
  Object.assign(expected.services['medplum-server'], { image, pull_policy: 'never' });
  const result = render(image);
  expect(result.success, result.stderr.toString()).toBeTrue();
  const actual = JSON.parse(result.stdout.toString());
  const probe = actual.services['medplum-server'].healthcheck;
  expect(probe.test.slice(0, 3)).toEqual(['CMD', 'bun', '-e']);
  expect(probe.test[3]).toContain('/healthcheck');
  expected.services['medplum-server'].healthcheck = probe;
  expect(actual).toEqual(expected);
});

test('a missing image fails before the server is replaced', () => {
  const result = render('');
  expect(result.success).toBeFalse();
  expect(result.stderr.toString()).toContain('MEDBUN_IMAGE');
});

test('the PostgreSQL health check avoids the database locked during snapshot restores', () => {
  const result = Bun.spawnSync(['docker', 'compose', 'config', '--format', 'json'], { cwd: import.meta.dir });
  expect(result.success, result.stderr.toString()).toBeTrue();
  const pg = JSON.parse(result.stdout.toString()).services.postgres;
  const probe: string[] = pg.healthcheck.test;
  expect(pg.init).toBeTrue();
  expect(probe.slice(0, 2)).toEqual(['CMD', 'pg_isready']);
  expect(probe).toContain('-d');
  expect(probe[probe.indexOf('-d') + 1]).toBe('postgres');
  expect(probe).toContain('-t');
  expect(pg.healthcheck.timeout).toMatch(/^\d+s$/);
  expect(Number(pg.healthcheck.timeout.slice(0, -1))).toBeGreaterThan(Number(probe[probe.indexOf('-t') + 1]));
});
