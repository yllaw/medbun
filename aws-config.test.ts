import { expect, test } from 'bun:test';
import { syntheticSecret } from './api.ts';
import { createAwsConfigHandler } from './aws-config.ts';
import { verifyConfigReads, verifyMissingSecret } from './aws.ts';
import config from './server-config.json';

const ssm = 'AmazonSSM.GetParametersByPath';
const secrets = 'secretsmanager.GetSecretValue';

function fixture() {
  const handle = createAwsConfigHandler();
  const post = (target: string, body: object) => handle(new Request('http://aws/', {
    method: 'POST', headers: { 'x-amz-target': target }, body: JSON.stringify(body),
  }));
  const audit = async () => (await handle(new Request('http://aws/audit'))).json();

  async function parameters(path: string) {
    const request = { Path: path, WithDecryption: true };
    const first = await (await post(ssm, request)).json();
    expect(first.Parameters.length).toBeLessThanOrEqual(10);
    expect(typeof first.NextToken).toBe('string');
    const second = await (await post(ssm, { ...request, NextToken: first.NextToken })).json();
    expect(second.Parameters.length).toBeLessThanOrEqual(10);
    expect(second.NextToken).toBeUndefined();
    const values: Record<string, string> = {};
    for (const { Name, Value } of [...first.Parameters, ...second.Parameters]) {
      expect(Name.startsWith(path)).toBe(true);
      values[Name.slice(path.length)] = Value;
    }
    return values;
  }

  return { audit, post, parameters };
}

test('replicas and replacements receive both pages, the same signing key and separate connection secrets', async () => {
  const { audit, post, parameters } = fixture();
  const path = '/medbun/blue/';
  const blue = await parameters(path);
  expect(blue.port).toBe('9103');
  expect(blue.baseUrl).toBe('http://server:9103/');
  expect(blue.binaryStorage).toBe('s3:medbun');
  expect(blue.database).toBeUndefined();
  expect(blue.redis).toBeUndefined();
  expect(blue.signingKey.includes('BEGIN ENCRYPTED PRIVATE KEY')).toBe(true);
  expect(blue.signingKeyPassphrase.includes(syntheticSecret)).toBe(true);
  for (const replica of ['/medbun/green/', path]) {
    const values = await parameters(replica);
    expect(values.signingKey === blue.signingKey && values.signingKeyPassphrase === blue.signingKeyPassphrase).toBe(true);
  }
  const database = await (await post(secrets, { SecretId: blue.DatabaseSecrets })).json();
  const redis = await (await post(secrets, { SecretId: blue.RedisSecrets })).json();
  expect(JSON.parse(database.SecretString)).toEqual(config.database);
  expect(JSON.parse(redis.SecretString)).toEqual(config.redis);
  const counts = await audit();
  expect(counts[path]).toEqual({ first: 2, next: 2, database: 1, redis: 1, missing: 0 });
  expect(counts['/medbun/green/']).toEqual({ first: 1, next: 1, database: 0, redis: 0, missing: 0 });
});

test('missing Redis secret returns a static service error after the database secret loads', async () => {
  const { audit, post, parameters } = fixture();
  for (const path of ['/medbun/missing-blue/', '/medbun/missing-green/']) {
    const values = await parameters(path);
    expect((await post(secrets, { SecretId: values.DatabaseSecrets })).status).toBe(200);
    const error = await post(secrets, { SecretId: values.RedisSecrets });
    expect(error.status).toBe(400);
    expect(await error.json()).toEqual({ __type: 'ResourceNotFoundException', message: 'Required Redis secret is missing' });
    expect((await audit())[path]).toEqual({ first: 1, next: 1, database: 1, redis: 0, missing: 1 });
  }
});

test('invalid paths, disabled decryption and mismatched page tokens do not count as successful requests', async () => {
  const { audit, post } = fixture();
  const request = { Path: '/medbun/blue/', WithDecryption: true };
  const first = await (await post(ssm, request)).json();
  for (const change of [{ Path: '/other/' }, { WithDecryption: false }, { NextToken: 'unknown' },
    { Path: '/medbun/green/', NextToken: first.NextToken }]) {
    expect((await post(ssm, { ...request, ...change })).status).toBe(400);
  }
  expect((await post(secrets, { SecretId: '/medbun/blue/unknown' })).status).toBe(400);
  expect((await audit())[request.Path]).toEqual({ first: 1, next: 0, database: 0, redis: 0, missing: 0 });
});

test('only the expected startup failure with no fixture secrets passes', () => {
  const message = 'Fatal error during startup: ResourceNotFoundException: Required Redis secret is missing';
  verifyMissingSecret(1, message);
  for (const exit of [0, 137, null]) {
    expect(() => verifyMissingSecret(exit, message)).toThrow('Expected startup to fail');
  }
  expect(() => verifyMissingSecret(1, 'Fatal error during startup')).toThrow('Missing expected startup diagnostic');
  for (const leak of [syntheticSecret, '-----BEGIN ENCRYPTED PRIVATE KEY-----', 'signingKeyPassphrase']) {
    expect(() => verifyMissingSecret(1, message + leak)).toThrow('exposed a fixture secret');
  }
});

test('the audit requires both pages and both secret requests on every startup', async () => {
  const { audit, post, parameters } = fixture();
  for (const replica of ['blue', 'green']) {
    for (const path of [`/medbun/missing-${replica}/`, `/medbun/${replica}/`, `/medbun/${replica}/`]) {
      const values = await parameters(path);
      await post(secrets, { SecretId: values.DatabaseSecrets });
      await post(secrets, { SecretId: values.RedisSecrets });
    }
  }
  const counts = await audit();
  verifyConfigReads(counts);
  for (const [path, field] of [['/medbun/blue/', 'next'], ['/medbun/green/', 'redis'], ['/medbun/missing-green/', 'database']]) {
    const incomplete = structuredClone(counts);
    incomplete[path][field]--;
    expect(() => verifyConfigReads(incomplete)).toThrow();
  }
});
