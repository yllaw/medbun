import { generateKeyPairSync } from 'node:crypto';
import { join } from 'node:path';
import config from './server-config.json';

export async function writeSharedConfig(directory: string, overrides: Partial<typeof config> = {}) {
  const signingKeyPassphrase = crypto.randomUUID();
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const signingKey = privateKey.export({
    type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: signingKeyPassphrase,
  });
  await Bun.write(join(directory, 'server.json'), JSON.stringify({
    ...config, binaryStorage: 's3:medbun', awsRegion: 'us-east-1', signingKey, signingKeyPassphrase, ...overrides,
  }));
}
