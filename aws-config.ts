import { generateKeyPairSync } from 'node:crypto';
import config from './server-config.json';

const paths = ['/medbun/blue/', '/medbun/green/', '/medbun/missing-blue/', '/medbun/missing-green/'];

function reply(body: object, status = 200) {
  return Response.json(body, { status, headers: { 'content-type': 'application/x-amz-json-1.1' } });
}

export function createAwsConfigHandler() {
  const counts = new Map(paths.map(path => [path, { first: 0, next: 0, database: 0, redis: 0, missing: 0 }]));
  const { database, redis, ...defaults } = config;
  const signingKeyPassphrase = defaults.defaultSuperAdminClientSecret + '-' + crypto.randomUUID();
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const signingKey = privateKey.export({
    type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: signingKeyPassphrase,
  });
  const settings = {
    ...defaults, port: 9103, baseUrl: 'http://server:9103/', binaryStorage: 's3:medbun', awsRegion: 'us-east-1',
    signingKey, signingKeyPassphrase,
  };

  return async (req: Request) => {
    const route = new URL(req.url).pathname;
    if (req.method === 'GET' && route === '/audit') return Response.json(Object.fromEntries(counts));
    const invalid = () => reply({ __type: 'ValidationException', message: 'Unexpected fixture request' }, 400);
    if (req.method !== 'POST' || route !== '/') return invalid();
    const body: unknown = await req.json().catch(() => undefined);
    if (!body || typeof body !== 'object') return invalid();
    const target = req.headers.get('x-amz-target');

    if (target === 'AmazonSSM.GetParametersByPath') {
      if (!('Path' in body) || typeof body.Path !== 'string' || !('WithDecryption' in body) || body.WithDecryption !== true) return invalid();
      const path = body.Path;
      const audit = counts.get(path);
      if (!audit) return invalid();
      const token = path + 'page-2';
      const next = 'NextToken' in body;
      if (next && (body.NextToken !== token || audit.next >= audit.first)) return invalid();
      const parameters = Object.entries({
        DatabaseSecrets: path + 'database', ...settings, RedisSecrets: path + 'redis',
      }).map(([name, value]) => ({ Name: path + name, Type: 'SecureString', Value: String(value) }));
      if (next) {
        audit.next++;
        return reply({ Parameters: parameters.slice(10) });
      }
      audit.first++;
      return reply({ Parameters: parameters.slice(0, 10), NextToken: token });
    }

    if (target === 'secretsmanager.GetSecretValue' && 'SecretId' in body && typeof body.SecretId === 'string') {
      const id = body.SecretId;
      const path = id.slice(0, id.lastIndexOf('/') + 1);
      const audit = counts.get(path);
      if (!audit) return invalid();
      if (id === path + 'database') {
        audit.database++;
        return reply({ SecretString: JSON.stringify(database) });
      }
      if (id === path + 'redis') {
        if (path.includes('/missing-')) {
          audit.missing++;
          return reply({ __type: 'ResourceNotFoundException', message: 'Required Redis secret is missing' }, 400);
        }
        audit.redis++;
        return reply({ SecretString: JSON.stringify(redis) });
      }
    }
    return invalid();
  };
}

if (import.meta.main) Bun.serve({ port: 8080, fetch: createAwsConfigHandler() });
