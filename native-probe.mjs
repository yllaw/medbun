import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require = createRequire('/usr/src/medplum/packages/server/package.json');
const bcrypt = require('bcrypt');
const hash = await bcrypt.hash('synthetic-local-only', 10);
assert.equal(await bcrypt.compare('synthetic-local-only', hash), true);
assert.equal(await bcrypt.compare('wrong-value', hash), false);
const packages = {};
for (const name of ['bcrypt', 'bullmq', 'express', 'pg', 'ioredis', 'ws']) {
  packages[name] = require(`${name}/package.json`).version;
}
console.log(JSON.stringify({ runtime: process.versions.bun ? `Bun ${process.versions.bun}` : `Node ${process.versions.node}`, bcryptNativeRoundTrip: true, packages, command: readFileSync('/proc/1/cmdline', 'utf8').split('\0') }));
