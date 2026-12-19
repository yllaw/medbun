import { IMAGES, NETWORK, RUNTIMES, entrypoint, mounts, prepare } from './prototype.ts';
import { run } from './release.ts';
import { withCollector } from './telemetry.ts';

prepare();
for (const engine of RUNTIMES) {
  await withCollector(engine + '-canary', '', async read => {
    const image = IMAGES[engine];
    const preload = engine === 'node' ? entrypoint(image).slice(1, -1)
      : ['--preload', './packages/server/dist/otel/instrumentation.js', '--preload', './medbun-preload.ts'];
    console.log(run(['docker', 'run', '--rm', '--network', NETWORK, '--cpus', '1', '--memory', '1g',
      ...mounts, '--env', 'OTLP_TRACE_ENDPOINT=http://collector:4318/v1/traces',
      '--env', 'OTEL_LOGS_EXPORTER=none', '--env', 'OTEL_METRICS_EXPORTER=none',
      '--entrypoint', engine, image, ...preload, '/prototype/otel-canary.ts']));
    const {scopes, decodeErrors} = await read();
    if (decodeErrors.length || scopes['prototype-canary'] !== 1 || scopes['@opentelemetry/instrumentation-http'] !== 1) {
      throw new Error(`${engine} failed the manual and outgoing HTTP span check`);
    }
    console.log(`${engine} exported one manual span and one HTTP child span`);
  });
}
