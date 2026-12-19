import { readFixture, request, token, workload } from './api.ts';
import { validateResponse } from './metrics.ts';

const fixture = await readFixture();
const spec = workload('search', fixture.patientIds[0], fixture.botId);
const response = await request(await token(fixture.clientId), spec.path, { headers: { traceparent: Bun.argv[2] } });
validateResponse(response.status, response.body, spec);
