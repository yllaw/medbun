# Test service recovery under load

Run from the repository root with Bun 1.5.0 and Docker Compose v2 or later.

```sh
bun release.ts build
bun resilience.ts
```

The default run is strict. If the server exits during a dependency outage, it stays down and the run fails. The [rehearsal](../resilience.ts) creates a uniquely named Compose project with synthetic data, an internal network and no published ports. Redis uses an append-only file for this test. The script stops services only in this project. It removes its containers and volumes on exit.

## Compare PostgreSQL recovery on Bun and Node

Build Medbun as above and pull the official image pinned in the same Dockerfile.

```sh
docker pull "$(sed -n 's/^ARG MEDPLUM_IMAGE=//p' Dockerfile)"
MEDBUN_BINARY_ENCODING=br bun resilience-compare.ts
```

The [comparison](../resilience-compare.ts) stops PostgreSQL during Patient writes in four fresh Compose projects on one host. Both runtimes use the same Bun traffic client, PostgreSQL, Redis and server configuration. Each image runs once with restarts disabled and once under Docker supervision. The command runs all four trials, writes `artifacts/recovery.json` and exits with an error if any trial failed.

To test a published image, pull the exact Medbun index reference from its release notes. Set `MEDBUN_RECOVERY_IMAGE` to that `ghcr.io/yllaw/medbun@sha256:…` reference before running the comparison. Use a checkout with matching Dockerfile pins. The command queries the registry for the native Linux manifest of each pinned index. A local build has only a local image ID until publication.

To repeat one trial, run `bun resilience.ts --postgres-only --runtime node` or substitute `bun` for `node`. Add `--supervised` for the restart test. The full service and restore rehearsal still runs by default.

### Read the comparison

Check the strict row first. `survived` means the original process stayed up. `exited` means it stopped. A supervised row distinguishes an `observed` exit from an `injected` exit. Only an observed restart with exit code 1 and an uncaught PostgreSQL shutdown error counts as recovery from that error. An injected restart tests Docker's restart policy. A single trial can miss the shutdown race.

The first-write time starts when the client sees the PostgreSQL start signal. The client searches for every acknowledged Patient by identifier and requires exactly one match with the original resource ID. Timeouts and transport errors leave the write outcome uncertain. The client searches for those identifiers separately, reports how many it found and rejects duplicates. A question mark means verification did not finish. See `process.json` for exits and `postgres.json` for traffic under the run's `evidence/` directory.

The [Resilience workflow](../.github/workflows/resilience.yml) publishes a job summary and JSON artifact per architecture, including failures. For new releases, the [release workflow](../.github/workflows/release.yml) pairs the reports with the tested images before publishing. The release notes show each platform's Bun and Node manifests. Download `recovery.json` from that release for the detailed results. A reported failure stays visible and does not block publication. Missing or inconsistent report files stop the release. Older releases may have no report.

## What to expect

A separate client creates Patients throughout three planned interruptions. The test stops Medbun, PostgreSQL and Redis one at a time. It confirms a clean exit and waits for two requests to finish while the service is stopped before restarting it. Writes use fresh connections and a three-second deadline. Failed requests can include HTTP 400 while PostgreSQL shuts down. The client records each outcome and never retries a Patient identifier.

After each restart, writes must resume within 90 seconds. The client checks a second write, signs in again, compares every acknowledged Patient with its original identifier, and checks a Binary by length, media type and SHA-256. It triggers a new queued subscription and looks up all the Task markers again. Each must still have one completed Task with the original ID. The host checks server, PostgreSQL and Redis health.

Finally, the test stops the server, dumps PostgreSQL and restores the dump into a new database. It copies the binary backup into a fresh directory, starts an empty Redis instance and brings Medbun back. Recreating the services can change the server address, so the synthetic client uses a [one-second DNS cache](https://bun.com/docs/runtime/networking/dns). The client repeats the read and subscription checks. Look for `Restored database, files and Task effects verified` in the output.

## Test supervised recovery

Build the image above, then run the same drill with Docker supervising the server.

```sh
MEDBUN_BINARY_ENCODING=br bun resilience.ts --supervised
```

The [Compose override](../examples/compose.supervised.yaml) enables an init process and sets `restart: on-failure:10` on `medplum-server` only. Docker can retry a nonzero exit up to ten times. A clean exit or a hung process does not trigger this [restart policy](https://docs.docker.com/engine/containers/start-containers-automatically/).

While PostgreSQL is down, the rehearsal checks whether the server exited. If it stayed up, the rehearsal sends `SIGUSR2` inside its disposable container to force an exit. Docker must restart the same container. The client must still resume writes within 90 seconds and verify the saved data after recovery and restore.

To try the policy in staging, add `-f examples/compose.supervised.yaml` after your existing Compose files. Review the effective `medplum-server` configuration before applying it. The override replaces any existing restart policy. If your orchestrator already manages restarts, test its policy instead. The failure injection belongs only to the isolated rehearsal.

## Check Binary transfer encoding

Automatic [Resilience runs](../.github/workflows/resilience.yml) request Brotli on both architectures. Local and manual runs default to identity. When testing compression, the client requests the compressed file first, then repeats the read with identity. It verifies the encoding, decoded length and SHA-256 on both reads. Select an encoding in the manual workflow or run one of these commands.

```sh
MEDBUN_BINARY_ENCODING=gzip bun resilience.ts
MEDBUN_BINARY_ENCODING=br bun resilience.ts
```

**Brotli on Medbun r1.** On Linux ARM64 the first download after a restart could stall at 262,144 compressed bytes. Bun 1.5.0 sometimes signaled backpressure with an empty HTTP buffer. The compression middleware paused with 36 bytes left and waited for a `drain` event that never arrived. If you still use r1, request identity for Binary reads until you can upgrade.

Starting with r2, [Medbun continues the Brotli stream](../brotli.ts) in that empty-buffer state. It still waits for queued bytes to drain. The [rollback rehearsal](run.md#rehearse-rollback) checks Brotli and normal negotiation on the same file after each runtime switch.

## Read the results

**PostgreSQL shutdown during writes.** If the rehearsal fails at `postgres-recovered`, check the server logs for an uncaught `57P01` (administrative shutdown). On Linux ARM64, stopping PostgreSQL during concurrent Patient writes caused the official Medplum 5.3.1 image and Medbun r1 and r2 to exit with status 1, even with compression disabled. The strict test leaves this failure visible. For planned maintenance, drain writes and stop the server before stopping PostgreSQL. In staging, verify that your supervisor brings the server back after an unexpected database outage.

The script prints the path to `artifacts/medbun-resilience-*/evidence/`. In a supervised run, open `supervision.json` to see the server start times, exit codes and restart count.

- `observed` means the server exited on its own. The test requires exit code 1 and a log entry for an uncaught PostgreSQL administrative shutdown.
- `injected` means the server was still running and the test forced an exit. Expect code 140 for the signal. This confirms the restart mechanism works even when the database shutdown race does not occur.

If the [Docker event history](https://docs.docker.com/reference/cli/docker/system/events/) is incomplete, the rehearsal fails because it cannot account for each restart. Use a quiet Docker host for the drill.

Each service report counts attempts and errors during interruption and recovery. `duringOutage` counts attempts completed while the service was confirmed down. `recoveryMs` measures time from the client observing the start signal until the first successful write. The report also lists cumulative verified writes and Task effects.

Read-back records the outcome of ambiguous writes at the time of the search. The test checks completed queue effects and fresh deliveries. It cannot establish whether in-flight jobs survive a crash, whether late retries occur, or how long a production restore takes. Use your own staging data volumes, routing and backup procedures to measure recovery objectives.

The Resilience workflow runs each Monday, on request, and on pull requests that change the rehearsal, server packaging or Brotli handling. Each architecture runs strict and supervised jobs separately. Each job uploads the JSON reports without the database or binary files.
