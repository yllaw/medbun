# Self-hosting Medbun

**Use a disposable staging deployment with synthetic data.** Keep the official Medplum server for production until the compatibility and recovery checks below pass on your deployment. Medbun changes how the server builds and runs. It leaves the application, database migrations, storage model, and operational responsibilities with Medplum and its operator.

## Qualification on December 18, 2026

The local Linux ARM64 comparison used [Medplum 5.3.1](https://github.com/medplum/medplum/tree/87a80a0c8fdbbb35d6d8c080f522f382e610203a), Node 24.22.1, and [Bun 1.5.0](https://bun.com/blog/bun-v1.5). Both servers reported `5.3.1-87a80a0`. PostgreSQL 16 and Redis 7 ran on isolated Docker networks.

| Check | Result |
| --- | --- |
| Startup | Both servers migrated an empty database and reported healthy PostgreSQL and Redis connections. Bun also restarted with the upstream `env` configuration argument. Both images passed native bcrypt hashing and verification. |
| Application behavior | Both passed all nine [smoke checks](../smoke.mjs) on the same restored fixture. The checks cover OAuth, denial of anonymous access, invalid FHIR, ordered search, transaction persistence and rollback, local Bot execution, queued subscription delivery, and project isolation. |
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

The initial Bun build exported HTTP, PostgreSQL and Redis spans but lost Express spans and route names. Bun's ESM import skipped the CommonJS instrumentation hook. When either upstream OTLP endpoint is configured, a [Bun preload](../preload.cjs) now loads Express through that hook after Medplum initializes its SDK. The [trace check](../verify_telemetry.py) requires one `GET /fhir/R4/{*splat}` span under the caller, connected middleware and database spans, and unique span IDs. A pool connection alone cannot satisfy the SQL check.

The first short trials ended before the SDK's 60-second metric export. The [local collector](../otel-collector.mjs) now counts decoded metric data points. The manual trace canary disables the unused log and metric exporters to prevent unrelated retries. In staging, set `OTLP_TRACE_ENDPOINT` and `OTLP_METRICS_ENDPOINT` to your collector's HTTP endpoints and verify the signals you use. Check outbound calls and background work separately.

The [ten-minute runs](https://github.com/yllaw/medbun/tree/fc06a03218f067bd6a4bbca394754b95564cf1ac) produced the same set of span names. Only Node exported `http.client.request.duration`, `v8js.gc.duration` and `v8js.resource.active` in those runs.

A separate loopback test showed that named `node:http` imports on Bun still used the original function after the SDK instrumented the module. The preload now calls `syncBuiltinESMExports()`. On retest, `http.get` propagated a child span and exported client duration on both runtimes. The [canary](../otel-canary.mjs) checks the header at the receiver and verifies both spans. Native `fetch` sent no trace header on either runtime in the loopback test. Check real integrations directly and review dashboards that depend on V8-specific signals.

### Synthetic fixture and PostgreSQL

The old seed script received HTTP 403 when the workload client created Bots on either runtime. The [upstream client policy](https://github.com/medplum/medplum/blob/87a80a0c8fdbbb35d6d8c080f522f382e610203a/packages/server/src/fhir/default-access-policies.ts#L162-L170) grants read-only Bot access. The fixture administrator now provisions the trusted Bots. The project client runs the workloads.

PostgreSQL restarted twice during large fixture copies. We reproduced the same failure on PostgreSQL 16.14 with the Medplum server stopped and a 794 MB synthetic template. The copy held a database lock that blocked the health check's connection to `medplum`. Docker timed out its shell after two seconds. The same `pg_isready` process then appeared under PID 1, the PostgreSQL supervisor. When the probe reached its [three-second timeout](https://www.postgresql.org/docs/16/app-pg-isready.html) and exited with code 2, PostgreSQL logged that PID as a failed server process and [initiated recovery](https://github.com/postgres/postgres/blob/REL_16_14/src/backend/postmaster/postmaster.c#L3387-L3432).

The [test Compose file](../compose.yaml) now runs a [container init process](https://docs.docker.com/reference/compose-file/services/#init), invokes `pg_isready` directly over TCP against the separate `postgres` database and gives Docker six seconds for a three-second probe. All six repeat copies of the same 794 MB template passed, three each with [`WAL_LOG` and `FILE_COPY`](https://www.postgresql.org/docs/16/sql-createdatabase.html). Each retained 10,000 Observations and none triggered recovery. The controller uses `FILE_COPY` for local snapshots. Production backup and restore require separate testing.

### Restart and rollback after the tracing fix

A further three-minute run with the updated preload completed 3,490 requests with zero failures. Bun exported 66 metric names, including HTTP client duration in all three batches. Only the two V8 metrics remained absent compared with the Node run.

The 175 transactions created 525 Observations. During a separate restart test, Docker sent PostgreSQL a kill signal one second into a shutdown checkpoint. PostgreSQL recovered and the official Node server read all 525 records and ran the stored Bot. The Compose file now sets a 60-second shutdown grace period. On repeat, PostgreSQL finished its checkpoint and restarted cleanly. Node again verified all 525 IDs, Patient references and values and executed the Bot. CI checks the stop timeout and exit status before reopening the seeded volume.

## What the image contains

The [Dockerfile](../Dockerfile) downloads a checksum-pinned release archive. It compiles the same two TypeScript entry points as [Medplum's build](https://github.com/medplum/medplum/blob/87a80a0c8fdbbb35d6d8c080f522f382e610203a/packages/server/build.mjs) and leaves package imports external. Bun produces JavaScript for its own runtime. The image uses neither native ahead-of-time compilation nor a standalone executable.

The final stage inherits the matching official server image, including production dependencies, compiled workspace libraries, assets, and Node. Bun runs as PID 1 under UID 1000. The server loads the upstream telemetry initializer with Bun's `--preload`. The Node comparison runs the original Medplum image with its own instrumentation loader. Using `--entrypoint node` on Medbun would still use Bun's compiled files.

## Try the image in staging

1. Start with an [upstream Medplum deployment](https://www.medplum.com/docs/self-hosting) on the **same Medplum release**. Pin the official server image by digest for rollback. Use a disposable copy of your configuration, database, queue, and binary storage.

   **Check binary storage before replacing the server.** The [upstream Compose example](https://github.com/medplum/medplum/blob/87a80a0c8fdbbb35d6d8c080f522f382e610203a/docker-compose.full-stack.yml) uses `latest` and stores files inside the server container. Recreating it can discard those files. Move them to a persistent mount or object store and verify a restore first.

2. In the Medbun checkout on the staging host, build the image and export its tag. Record the versions and revision that the build verifies.

   ```sh
   python3 release.py build
   export MEDBUN_IMAGE="$(python3 release.py image)"
   ```

3. Keep your existing [configuration argument](https://www.medplum.com/docs/self-hosting/setting-configuration), network, health probes, volumes, and other services. Remove any explicit Node entry point. If the service is named `medplum-server`, save this override beside the staging Compose file as `compose.medbun.yaml`.

   ```yaml
   services:
     medplum-server:
       image: ${MEDBUN_IMAGE:?Set MEDBUN_IMAGE to the locally built tag}
       pull_policy: never
   ```

4. Switch to your staging stack directory in the same shell. With your staging Compose file named `docker-compose.yml`, validate the merged configuration before replacing the server.

   ```sh
   docker compose -f docker-compose.yml -f compose.medbun.yaml config --quiet
   docker compose -f docker-compose.yml -f compose.medbun.yaml up -d --no-deps medplum-server
   ```

5. Check `GET /healthcheck` through your normal ingress. Require HTTP 200, the expected version and revision, and true values for `ok`, `postgres`, and `redis`. Check any configured readers and additional Redis instances too. The `runtime` field reports a Node compatibility version on Bun. Check the container executable and run `bun --version` inside it to identify Bun.
6. Exercise the workflows below. Drain traffic and workers before a switch back. Remove the override and recreate the server using the saved official image. Verify the same records, binary files, and pending jobs. Rehearse schema upgrades separately. Replacing the image cannot undo database migrations.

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

Medbun follows stable tagged server releases. It downloads upstream source at build time and keeps no editable application fork. A tag without a corresponding published server image cannot advance the pins. The [release tool](../release.py) leaves the previous pins in place if it cannot resolve the release. Review the upstream changes and the [compatibility results](run.md) before promotion. If upstream changes its build or entry points, update the packaging and repeat qualification.

Once Medplum ships a supported Bun server, compare that image against the same checks and retire this packaging layer.
