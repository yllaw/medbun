import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const serverRequire = createRequire('/usr/src/medplum/packages/server/package.json');
const bcrypt: {
  hash(value: string, rounds: number): Promise<string>;
  compare(value: string, hash: string): Promise<boolean>;
} = serverRequire('bcrypt');
const hash = await bcrypt.hash('synthetic-local-only', 10);
assert.equal(await bcrypt.compare('synthetic-local-only', hash), true);
assert.equal(await bcrypt.compare('wrong-value', hash), false);
const packages: Record<string, string> = {};
for (const name of ['bcrypt', 'bullmq', 'express', 'pg', 'ioredis', 'ws']) {
  packages[name] = serverRequire(`${name}/package.json`).version;
}
console.log(JSON.stringify({
  runtime: process.versions.bun ? `Bun ${process.versions.bun}` : `Node ${process.versions.node}`,
  bcryptNativeRoundTrip: true, packages,
  command: readFileSync('/proc/1/cmdline', 'utf8').split('\0'),
}));
