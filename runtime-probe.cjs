const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

async function inspectServer(source, requestedPort) {
  const env = source === 'env';
  const raw = env ? '' : fs.readFileSync(source.slice(5), 'utf8');
  const config = env ? {} : JSON.parse(raw);
  const port = Number(requestedPort || (env ? process.env.MEDPLUM_PORT : config.port) || 8103);
  if (!Number.isInteger(port) || port < 1 || port > 65535) process.exit(1);
  const storage = env ? process.env.MEDPLUM_BINARY_STORAGE : config.binaryStorage;
  const report = {
    uid: process.getuid(), port, config: createHash('sha256').update(raw).digest('hex'),
    runtimeVersion: process.versions.bun || process.versions.node,
  };
  if (typeof storage === 'string' && /^(s3|gs|azure):.+/.test(storage)) {
    report.storage = 'external';
  } else if (typeof storage === 'string' && storage.startsWith('file:') && storage.length > 5) {
    report.storage = path.resolve(storage.slice(5));
    try {
      const directory = fs.opendirSync(report.storage);
      report.files = Boolean(directory.readSync());
      directory.closeSync();
      fs.accessSync(report.storage, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK);
      report.accessible = fs.realpathSync(report.storage) === report.storage;
    } catch {
      report.accessible = false;
    }
  }
  async function get(route) {
    try {
      const response = await fetch('http://127.0.0.1:' + port + route, {
        redirect: 'error', signal: AbortSignal.timeout(5000),
      });
      const body = await response.json();
      return { ...body, success: response.ok };
    } catch {
      return {};
    }
  }
  const [health, metadata] = await Promise.all([get('/healthcheck'), get('/fhir/R4/metadata')]);
  console.log(JSON.stringify({
    ...report, ok: health.success && health.ok, postgres: health.postgres, redis: health.redis,
    version: health.version, capability: metadata.success && metadata.resourceType === 'CapabilityStatement',
  }));
}

inspectServer(process.argv[1], process.argv[2]).catch(() => process.exit(1));
