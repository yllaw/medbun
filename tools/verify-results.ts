import { readComparison } from './benchmark-data.ts';
import { summaryJSON } from '../summarize.ts';

const data = `${import.meta.dir}/../benchmarks/2026-10-28`;
const { summary } = await readComparison(data, false);
if (summary.requests !== 75000 || summaryJSON(summary) !== await Bun.file(`${data}/summary.json`).text()) {
  throw new Error('Published summary differs from its raw measurements');
}
for (const runtime of ['node', 'bun']) {
  const smoke = await Bun.file(`${data}/${runtime}-smoke.log`).text();
  const { passed, checks } = JSON.parse(smoke.trimEnd().split('\n').at(-1)!);
  if (passed !== 9 || checks.length !== 9) throw new Error(`Expected nine smoke checks for ${runtime}`);
  const canary = await Bun.file(`${data}/${runtime}-canary-telemetry.json`).json();
  if (canary.scopes['prototype-canary'] !== 1 || !Bun.deepEquals(canary.decodeErrors, [])) {
    throw new Error(`Invalid ${runtime} telemetry canary`);
  }
}
const node = await Bun.file(`${data}/node-telemetry.json`).json();
const bun = await Bun.file(`${data}/bun-telemetry.json`).json();
if (node.scopes['@opentelemetry/instrumentation-http'] !== 124 || !Bun.deepEquals(bun.scopes, {})) {
  throw new Error('Unexpected historical telemetry coverage');
}
console.log('Verified 40 measured batches, 75000 successful requests, exact summary replay and compatibility evidence.');
