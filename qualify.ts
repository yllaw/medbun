import assert from 'node:assert/strict';
import {ARTIFACTS, IMAGES, client, prepare, restore, start, stop} from './prototype.ts';
import {withCollector} from './telemetry.ts';
import {verify} from './verify_telemetry.ts';

prepare();
const label = 'bundled';
const trace = crypto.getRandomValues(new Uint8Array(16)).toHex();
const parent = crypto.getRandomValues(new Uint8Array(8)).toHex();
IMAGES.bun = 'medbun:full-aot';
restore();
await withCollector(label, trace, async read => {
  try {
    await start('bun', '2', {telemetry:true});
    await client('trace-probe.ts', '00-' + trace + '-' + parent + '-01');
    for (let i = 0; i < 100 && !(await read()).probe.some(s => s.rowCount); i++) await Bun.sleep(100);
    const probe = (await read()).probe;
    console.log('Search trace', probe.length, 'spans', probe.filter(s => s.scope.endsWith('-pg')).map(s => [s.name, s.rowCount]));
    assert.ok(probe.some(s => s.scope.endsWith('-pg') && s.name.startsWith('pg.query')));
    console.log(await client('smoke.ts'));
    const deadline = Date.now() + 75000;
    while (!(await read()).metricRequests && Date.now() < deadline) await Bun.sleep(1000);
  } finally {
    stop(label);
  }
  const report = await read();
  verify(report, parent, await Bun.file(ARTIFACTS + '/' + label + '-exit.json').json());
  assert.ok(report.probe.some(s => s.scope.endsWith('-pg') && s.rowCount), 'Missing upstream PG row count');
  console.log('Verified spans', report.probe.length, 'metric names', Object.keys(report.metrics).length);
});
