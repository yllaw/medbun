# Self-hosting Medbun

**Use a disposable staging deployment with synthetic data.** Keep the official Medplum server for production until the compatibility and recovery checks below pass on your deployment. Medbun changes how the server builds and runs. It leaves the application, database migrations, storage model, and operational responsibilities with Medplum and its operator.

## Backend compatibility on December 20, 2026

On Linux ARM64, the official Medplum 5.3.1 image and Medbun `5.3.1-bun1.5.0-r1` each passed [12 smoke checks](run.md#check-each-runtime) against the same restored fixture. Both delivered the expected Patient over a WebSocket and completed a queued Task after a deliberate Bot failure. The [rollback rehearsal](run.md#rehearse-rollback) also verified that each runtime could read the other’s files after the switch. These checks used local file storage and a single server on an internal Docker network.

[Rehearse rolling replacements](distributed.md) with two replicas, a shared signing key, and S3-compatible storage. To replace workers that serve live traffic, [switch a live deployment](live-switch.md).

## Qualification on December 18, 2026

The local Linux ARM64 comparison used [Medplum 5.3.1](https://github.com/medplum/medplum/tree/87a80a0c8fdbbb35d6d8c080f522f382e610203a), Node 24.22.1, and [Bun 1.5.0](https://bun.com/blog/bun-v1.5). Both servers reported `5.3.1-87a80a0`. PostgreSQL 16 and Redis 7 ran on isolated Docker networks.

| Check | Result |
| --- | --- |
| Startup | Both servers migrated an empty database and reported healthy PostgreSQL and Redis connections. Bun also restarted with the upstream `env` configuration argument. Both images passed native bcrypt hashing and verification. |
| Application behavior | Both passed the original nine smoke checks on the same restored fixture. They covered OAuth, denial of anonymous access, invalid FHIR, ordered search, transaction persistence and rollback, local Bot execution, queued subscription delivery, and project isolation. |
| Runtime rollback | After Bun stopped, the same-release official Node image read the same 23 Observation IDs for a test Patient, including three new writes, and executed the stored Bot. Both processes exited with status zero. The test kept the database and local binary directory in place. |
| Automatic tracing | Both runtimes propagated the supplied W3C trace context through a named FHIR HTTP route, Express middleware, a PostgreSQL query and Redis operations. Both exported 22 spans for the search probe. |
| Export controls | Both images exported the manual canary and its HTTP child span. Both servers exported data points for HTTP request duration, FHIR reads and searches, and Bot execution time. |

### Sustained traffic

Both images ran for ten minutes with tracing and metrics enabled. Four closed-loop clients started at most 20 requests per second in total per runtime. Each stack used an independent copy of the same synthetic fixture with 500 Patients and 10,000 Observations. The servers each had one CPU and 2 GiB of memory.

| Measure | Bun 1.5.0 | Node 24.22.1 |
| --- | ---: | ---: |
| Validated requests | 11,849 | 11,849 |
| Failed requests | 0 | 0 |
| Patient reads / Observation searches | 7,109 / 2,963 | 7,109 / 2,963 |
| VM Bot executions / transactions | 1,185 / 592 | 1,185 / 592 |
| New Observations confirmed by SQL | 1,776 | 1,776 |
| HTTP / Express spans | 11,855 / 84,760 | 11,855 / 84,760 |
| Metric exports / distinct metric names | 10 / 65 | 10 / 68 |
| Server working set at one minute / last sample, MiB | 320.1 / 308.7 | 557.9 / 524.0 |
| Largest sampled server working set, MiB | 337.9 | 700.0 |

Each run also verified the three resources from its final transaction through FHIR. Two OAuth requests, the trace probe and those three reads account for six additional HTTP spans. Both servers exited with code zero after traffic stopped. Neither container ran out of memory.

The two runs overlapped on a shared Apple M1 Max host that also ran the PostgreSQL investigation. The isolated network blocked the optional upstream version check on both servers. Working set samples subtract inactive file cache from container memory about every 30 seconds. These trials establish bounded reliability on this fixture. They cannot establish relative speed, maximum capacity, long-term memory stability or behavior during an outage.

See the [per-minute results and resource samples](../benchmarks/2026-12-18/qualification.json) and [reproduction steps](run.md#run-sustained-traffic). The published commands run the two images sequentially so a single local fixture is sufficient.

### Traces and metrics

The initial Bun build exported HTTP, PostgreSQL and Redis spans but lost Express spans and route names. Bun's ESM import skipped the CommonJS instrumentation hook. When either upstream OTLP endpoint is configured, a [Bun preload](../preload.ts) now loads Express through that hook after Medplum initializes its SDK. The [trace check](../verify_telemetry.ts) requires one `GET /fhir/R4/{*splat}` span under the caller, connected middleware and database spans, and unique span IDs. A pool connection alone cannot satisfy the SQL check.

The first short trials ended before the SDK's 60-second metric export. The [local collector](../otel-collector.ts) now counts decoded metric data points. The manual trace canary disables the unused log and metric exporters to prevent unrelated retries. In staging, set `OTLP_TRACE_ENDPOINT` and `OTLP_METRICS_ENDPOINT` to your collector's HTTP endpoints and verify the signals you use. Check outbound calls and background work separately.

The [ten-minute runs](https://github.com/yllaw/medbun/tree/fc06a03218f067bd6a4bbca394754b95564cf1ac) produced the same set of span names. Only Node exported `http.client.request.duration`, `v8js.gc.duration` and `v8js.resource.active` in those runs.

A separate loopback test showed that named `node:http` imports on Bun still used the original function after the SDK instrumented the module. The preload now calls `syncBuiltinESMExports()`. On retest, `http.get` propagated a child span and exported client duration on both runtimes. The [canary](../otel-canary.ts) checks the header at the receiver and verifies both spans. Native `fetch` sent no trace header on either runtime in the loopback test. Check real integrations directly and review dashboards that depend on V8-specific signals.

### Synthetic fixture and PostgreSQL

The old seed script received HTTP 403 when the workload client created Bots on either runtime. The [upstream client policy](https://github.com/medplum/medplum/blob/87a80a0c8fdbbb35d6d8c080f522f382e610203a/packages/server/src/fhir/default-access-policies.ts#L162-L170) grants read-only Bot access. The fixture administrator now provisions the trusted Bots. The project client runs the workloads.

PostgreSQL restarted twice during large fixture copies. We reproduced the same failure on PostgreSQL 16.14 with the Medplum server stopped and a 794 MB synthetic template. The copy held a database lock that blocked the health check's connection to `medplum`. Docker timed out its shell after two seconds. The same `pg_isready` process then appeared under PID 1, the PostgreSQL supervisor. When the probe reached its [three-second timeout](https://www.postgresql.org/docs/16/app-pg-isready.html) and exited with code 2, PostgreSQL logged that PID as a failed server process and [initiated recovery](https://github.com/postgres/postgres/blob/REL_16_14/src/backend/postmaster/postmaster.c#L3387-L3432).

The [test Compose file](../compose.yaml) now runs a [container init process](https://docs.docker.com/reference/compose-file/services/#init), invokes `pg_isready` directly over TCP against the separate `postgres` database and gives Docker six seconds for a three-second probe. All six repeat copies of the same 794 MB template passed, three each with [`WAL_LOG` and `FILE_COPY`](https://www.postgresql.org/docs/16/sql-createdatabase.html). Each retained 10,000 Observations and none triggered recovery. The controller uses `FILE_COPY` for local snapshots. Production backup and restore require separate testing.

### Restart and rollback after the tracing fix

A further three-minute run with the updated preload completed 3,490 requests with zero failures. Bun exported 66 metric names, including HTTP client duration in all three batches. Only the two V8 metrics remained absent compared with the Node run.

The 175 transactions created 525 Observations. During a separate restart test, Docker sent PostgreSQL a kill signal one second into a shutdown checkpoint. PostgreSQL recovered and the official Node server read all 525 records and ran the stored Bot. The Compose file now sets a 60-second shutdown grace period. On repeat, PostgreSQL finished its checkpoint and restarted cleanly. Node again verified all 525 IDs, Patient references and values and executed the Bot. CI checks the stop timeout and exit status before reopening the seeded volume.

## What the image contains

The [Dockerfile](../Dockerfile) downloads a checksum-pinned release archive. It compiles the same two TypeScript entry points as [Medplum's build](https://github.com/medplum/medplum/blob/87a80a0c8fdbbb35d6d8c080f522f382e610203a/packages/server/build.mjs). A second build bundles statically reachable dependencies from the pinned production image and uses Bun 1.5.0 [experimental AOT](https://bun.com/docs/compiler/aot). Native bindings and dynamically loaded code can still use disk.

The final stage copies the matching Medplum filesystem without the Node executable or the old server bundle. Bun runs under UID 1000. By default it is PID 1. With the optional [supervised recovery override](resilience.md#test-supervised-recovery), Docker runs an init process as PID 1 and forwards signals to Bun. When telemetry is enabled, the [entry point](../bundle.ts) initializes the upstream SDK and applies standard HTTP, Express, PostgreSQL and Redis instrumentation to the bundled modules. The separate canary still uses disk preloads. See the [bundling experiment](https://medbun.org/aot/).

The official Node image remains the independent baseline for the compatibility tests, benchmark, and rollback. The earlier measurements above used the pre-AOT image. Validate the AOT release with your own workload before deployment.

## Run Medplum on Bun

Follow the [migration and rollback guide](migration.md) to switch an existing Medplum server to Bun on the same release. It includes a [Compose override](../examples/compose.medbun.yaml), storage checks, runtime verification, and steps to restore the exact Node image.

The repository's [Compose file](../compose.yaml) starts only test dependencies. Its fixed credentials, nonpersistent Redis, and internal network are specific to the experiment. The [test server settings](../server-config.json) also enable local Bots, use high quotas, and omit persistent storage signing keys. The test controller can replace its database and flush Redis. Keep it separate from staging and production.

## Production criteria

| Area | Evidence to require before rollout |
| --- | --- |
| Runtime compatibility | Run upstream server regressions on the target architecture. Exercise your sign-in flows, access policies, FHIR writes, subscriptions, WebSockets, streaming, Bots, and external integrations. Compare persisted results and errors against the same upstream release. |
| Observability | Confirm end-to-end traces, metrics, audit events, and alerts through the real collector. Check failed requests and background jobs. A manual span tests only the export path. |
| Storage and recovery | Use durable binary storage and stable signing keys. Verify signed downloads across restarts and replicas. Restore PostgreSQL and binaries together, then check queued jobs for loss and duplicate effects. |
| Operations | Exercise startup migrations on restored data, rolling restarts with active requests, dependency outages, and a rollback to the same-release Node image. Record recovery time and data loss against your objectives. |
| Capacity | Run sustained traffic with production instrumentation, limits, data volumes, and concurrency. Check tail latency, memory growth, connection pools, queue age, and error rates. The October benchmark used another compiler and runtime. |
| Deployment controls | Review [server settings](https://www.medplum.com/docs/self-hosting/server-config), secret management, TLS, allowed origins, quotas, backup access, and audit retention. Review the release and dependencies against your own compliance requirements. |

## Maintenance boundary

Medbun follows stable tagged server releases. It downloads upstream source at build time and keeps no editable application fork. A tag without a corresponding published server image cannot advance the pins. The [release tool](../release.ts) leaves the previous pins in place if it cannot resolve the release. Review the upstream changes and the [compatibility results](run.md) before promotion. If upstream changes its build or entry points, update the packaging and repeat qualification.

The [release workflow](../.github/workflows/release.yml) checks published stable Medplum releases from 5.3.1 onward each hour. It selects the newest missing version first and catches up one per run. To target one version, run Release on `main` with a version such as `5.3.1`. A failed build or test leaves that version eligible for another run. The resolved Dockerfile travels with the run as the `pins` artifact. The checked-in Dockerfile stays at the reviewed baseline.

Use the combined `ghcr.io/yllaw/medbun:<Medplum version>-bun<Bun version>-r<revision>` tag. A new packaging revision can ship with both upstream versions unchanged. The `-amd64` and `-arm64` tags are inputs to the combined image. Earlier `-bundled-aot` images lack the revision label required by doctor. Use the matching [GitHub release](https://github.com/yllaw/medbun/releases) to pin the index digest as `ghcr.io/yllaw/medbun@sha256:…`. Run your own staging checks before switching live traffic.

[Verify release provenance and platform SBOMs](release-evidence.md) before changing an image pin. The guide covers read-only checks for ECS and the [runtime patch policy](release-evidence.md#runtime-patch-policy). Use the combined release tag or its index digest. The `-candidate` tag stages the index while signing and verification are in progress.

If the combined image exists but the GitHub release is missing, the next discovery run attempts [release recovery](cli.md#recover-an-interrupted-release). It checks the original build evidence before completing the release.

Once Medplum ships a supported Bun server, compare that image against the same checks and retire this packaging layer.
