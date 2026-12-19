# Self-hosting Medbun

**Use a disposable staging deployment with synthetic data.** Keep the official Medplum server for production until the compatibility and recovery checks below pass on your deployment. Medbun changes how the server builds and runs. It leaves the application, database migrations, storage model, and operational responsibilities with Medplum and its operator.

## Qualification on December 18, 2026

The local Linux ARM64 comparison used [Medplum 5.3.1](https://github.com/medplum/medplum/tree/87a80a0c8fdbbb35d6d8c080f522f382e610203a), Node 24.22.1, and [Bun 1.5.0](https://bun.com/blog/bun-v1.5). Both servers reported `5.3.1-87a80a0`. PostgreSQL 16 and Redis 7 ran on isolated Docker networks.

| Check | Result |
| --- | --- |
| Startup | Both servers migrated an empty database and reported healthy PostgreSQL and Redis connections. Bun also restarted with the upstream `env` configuration argument. Both images passed native bcrypt hashing and verification. |
| Application behavior | Both passed all nine [smoke checks](../smoke.mjs) on the same restored fixture. The checks cover OAuth, denial of anonymous access, invalid FHIR, ordered search, transaction persistence and rollback, local Bot execution, queued subscription delivery, and project isolation. |
| Runtime rollback | After Bun stopped, the same-release official Node image read the same 23 Observation IDs for a test Patient, including three new writes, and executed the stored Bot. Both processes exited with status zero. The test kept the database and local binary directory in place. |
| Automatic tracing | Each runtime completed 30 reads, 30 searches, 30 transactions, and 30 Bot calls with zero validation failures. Both exported HTTP, PostgreSQL, and Redis spans. Only Node exported Express spans. Bun's HTTP spans lacked the route names seen on Node. |
| Export controls | Each manual canary delivered one span. The clients also logged export retries. Neither short workload produced a metrics request. Metrics parity remains unverified. |

The [local collector](../otel-collector.mjs) counted spans by instrumentation library. These counts show coverage in one run. They do not establish complete trace continuity or performance.

| Instrumentation | Node spans | Bun spans |
| --- | ---: | ---: |
| HTTP | 124 | 124 |
| Express | 924 | 0 |
| PostgreSQL | 936 | 938 |
| Redis | 1,920 | 1,923 |

The old seed script received HTTP 403 when the workload client created Bots on either runtime. The [upstream client policy](https://github.com/medplum/medplum/blob/87a80a0c8fdbbb35d6d8c080f522f382e610203a/packages/server/src/fhir/default-access-policies.ts#L162-L170) grants read-only Bot access. The fixture administrator now provisions the trusted Bots. The project client runs the workloads.

On a second database with a repeated seed, PostgreSQL restarted twice while copying the test snapshot after the server had stopped. The cause remains unknown. PostgreSQL's `FILE_COPY` strategy succeeded on that database. The [test controller](../prototype.py) now uses it for snapshots and restores. This was a local fixture copy, separate from production backup and recovery.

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
