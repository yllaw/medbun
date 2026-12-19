import assert from 'node:assert/strict';

const external = Object.keys((await Bun.file('packages/server/package.json').json()).dependencies);
const core = '@medplum/core';
const router = '@medplum/fhir-router';
const groups: Record<string, string[]> = {
  control: [],
  router: [router],
  core: [core],
  pg: ['pg'],
  medplum: [core, router],
  together: ['pg', core, router],
};
for (const [variant, group] of Object.entries(groups)) {
  const exclude = [...external.filter(n => !group.includes(n)), 'pg-native', 'pg-cloudflare', './user.cjs'];
  console.log(variant, group);
  const p = Bun.spawnSync([
    'bun', 'build', 'packages/server/dist/index.js', '--compile', '--aot', '--no-compile-runtime',
    ...exclude.flatMap(n => ['--external', n]), '--aot-allow-code-from-disk', '--compile-inspector',
    '--compile-exec-argv=--preload ./packages/server/dist/otel/instrumentation.js --preload ./medbun-preload.ts',
    '--outfile', '/lab/' + variant + '.aot',
  ], {stdout:'inherit', stderr:'inherit'});
  assert.ok(p.success, 'Build failed for ' + variant);
}
