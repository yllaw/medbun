import { expect, test } from 'bun:test';
import { METRICS, PREFIX, verify } from './verify_telemetry.ts';

const state = {ExitCode: 0, OOMKilled: false};
function report() {
  return {
    traceRequests: 2, metricRequests: 1, decodeErrors: [], metrics: Object.fromEntries(METRICS.map(key => [key, 1])),
    probe: [
      {id: 'http', parent: 'caller', scope: PREFIX + 'http', name: 'GET /fhir/R4/{*splat}'},
      {id: 'route', parent: 'http', scope: PREFIX + 'express', name: 'route'},
      {id: 'sql', parent: 'route', scope: PREFIX + 'pg', name: 'pg.query:SELECT medplum', rowCount: true},
      {id: 'redis', parent: 'route', scope: PREFIX + 'ioredis', name: 'get'},
    ],
  };
}

test('accepts out-of-order spans', () => {
  const data = report();
  data.probe.reverse();
  verify(data, 'caller', state);
});

test('requires the named route and incoming context', () => {
  const data = report();
  expect(() => verify(data, 'other', state)).toThrow('traceparent');
  data.probe[0].name = 'GET';
  expect(() => verify(data, 'caller', state)).toThrow('named FHIR');
});

test('requires Express with nested database spans', () => {
  for (const [index, field, value] of [[1, 'scope', 'other'], [2, 'parent', 'http'], [3, 'parent', 'http'],
    [2, 'name', 'pg-pool.connect']] as const) {
    const data = report();
    data.probe[index][field] = value;
    expect(() => verify(data, 'caller', state)).toThrow();
  }
});

test('rejects duplicate and disconnected spans', () => {
  const data = report();
  data.probe.push(data.probe[3]);
  expect(() => verify(data, 'caller', state)).toThrow('duplicate');
  data.probe[4] = {...data.probe[3], id: 'extra', parent: 'missing'};
  expect(() => verify(data, 'caller', state)).toThrow('Disconnected');
});

test('requires decodable exports and actual data points', () => {
  for (const invalid of [{traceRequests: 0}, {metricRequests: 0}, {decodeErrors: ['invalid']},
    {metrics: {}}, {metrics: {...report().metrics, [METRICS[0]]: 0}}]) {
    expect(() => verify({...report(), ...invalid}, 'caller', state)).toThrow();
  }
});

test('requires a clean shutdown', () => {
  for (const invalid of [{ExitCode: 137}, {OOMKilled: true}]) {
    expect(() => verify(report(), 'caller', {...state, ...invalid})).toThrow('shut down');
  }
});

test('requires the upstream row count hook on the nested PostgreSQL query', () => {
  const data = report();
  data.probe[2].rowCount = false;
  expect(() => verify(data, 'caller', state)).toThrow('row count');
});
