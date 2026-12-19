import { readFileSync } from 'node:fs';
import { token, request } from './api.mjs';
import { validateResponse } from './metrics.mjs';

const fixture = JSON.parse(readFileSync('/artifacts/fixture.json', 'utf8'));
const patientId = fixture.patientIds[0];
const response = await request(await token(fixture.clientId),
  `/fhir/R4/Observation?subject=Patient/${patientId}&_sort=-date&_count=20`,
  { headers: { traceparent: process.argv[2] } });
validateResponse(response.status, response.body, 'search', { patientId, entries: 20 });
