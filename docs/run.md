# Test the two server images

Use Docker with BuildKit, Compose v2 or later, and Bun 1.5.0. The benchmark controller requires a local Unix Docker socket, as provided by Docker Desktop on macOS and a local Linux Docker engine. Windows and remote Docker contexts are not supported by the resource collector.

Use native Linux AMD64 or ARM64 containers. Allow at least 4 GiB of available Docker memory for this project, plus memory for your other services.

## Run generated tests

Install the pinned development dependencies and run the property tests without Docker.

```sh
bun install --frozen-lockfile --ignore-scripts
bun test --aot properties.test.ts differential.test.ts
```

The [property suite](../properties.test.ts) runs 1,000 examples for each of five properties. It checks WebSocket message order and identity, Task search counts, retry histories, binary integrity and stable release selection. [fast-check](https://fast-check.dev/) reduces a failing example to a smaller input and reports the seed.

### Compare generated requests with Node.js

Build the pinned server and pull its matching official image. This command needs no existing seed or running Medplum installation.

```sh
bun release.ts build
docker pull "$(sed -n 's/^ARG MEDPLUM_IMAGE=//p' Dockerfile)"
bun differential.ts
```

The [comparison](../differential.ts) generates 12 synthetic scenarios once and runs them on each server in a separate disposable Docker project. Every scenario creates, updates and reads a Patient, writes one to four Observations in a transaction, submits a second transaction with a missing Observation code and searches by Patient in descending date order. The search asks for one extra result so a partial write from the rejected transaction fails the test.

Each server must return the expected status and persisted data. The comparison checks response status, content type and FHIR JSON, including error details, references and result order. It gives known runtime-generated IDs consistent names and ignores server update times and request tracing metadata. The command saves the inputs and normalized responses under `artifacts/medbun-differential-<id>/` for each runtime and removes its containers, network and database volume.

The [delegated access check](../authorization-probe.ts) runs once per server. A project client acts on behalf of a non-admin Practitioner. The check reads and updates a Patient, then verifies the calling application in `meta.author`, the Practitioner in `meta.onBehalfOf` and both original organizations in `meta.accounts`. Reads and updates of another project's Patient must return 404. The other project verifies that its Patient is unchanged.

The check repeats the update with a stale `If-Match` version, first alone and then after a create in a transaction. Both requests must return 412. The project reads the Patient and searches for the new identifier to rule out partial writes. The same transaction with the current version must update the Patient and create exactly one match.

### Replay a failure

Both suites default to seed `20261220` locally. CI uses the GitHub Actions run number, so a rerun keeps the same cases. Set `MEDBUN_TEST_SEED` to the signed 32-bit integer from the failing run. For example, to reproduce run 42 on the same commit and image pins, use

```sh
MEDBUN_TEST_SEED=42 bun test --aot properties.test.ts
MEDBUN_TEST_SEED=42 bun differential.ts
```

For a mismatch, compare the named step in each runtime's `results.json` for generated cases or `authorization.json` for delegated access and transaction checks. Keep a small regression test for any bug you fix.

## Rehearse rollback

Start with the pinned [Dockerfile](../Dockerfile) and a local Docker engine. No seed or running Medplum installation is required.

```sh
bun release.ts build
docker pull "$(sed -n 's/^ARG MEDPLUM_IMAGE=//p' Dockerfile)"
bun rollback.ts
```

Each run creates its own Compose project, internal network, PostgreSQL volume, Redis instance and binary directory. It publishes no ports. The rehearsal starts the official Node image, creates a synthetic project, Patient, file and Bot, then applies the [migration override](../examples/compose.medbun.yaml). Medbun reads the original data, runs the Bot, uploads a file, writes an Observation and triggers a subscription.

The original Node image must reopen the same data without a restore. Each runtime uploads a different file of random bytes. After each switch the test requests the original file with Brotli first, then with normal client negotiation. It checks the media type, decoded length and SHA-256 checksum of the files written so far. It also compares resource IDs, the Observation value and Patient reference, the Bot result and the single completed Task. It checks the executable, image ID, health and clean exit at each step.

Look for `Rollback passed`. The command removes its own containers, network and database volume on exit. The synthetic files and JSON results stay under `artifacts/medbun-rollback-<id>/`. The release workflow requires this rehearsal on both architectures.

## Replace a worker between subscription attempts

Build Medbun and pull the matching official image as in [Rehearse rollback](#rehearse-rollback). Then run the [replacement test](../replacement.ts).

```sh
bun replacement.ts
```

The test replaces Bun with Bun, rolls back from Bun to Node, and replaces Node with Node as a control. Each pair gets its own isolated Compose project. Both workers in a pair use the same PostgreSQL database, Redis queue, and file store.

1. A Bot creates an in-progress Task and throws. After the first server exits cleanly, Redis must still hold one delayed subscription job for that Patient.
2. A fresh server must finish the same job on the second attempt. The probe checks that the marker still matches only the original Task. Its history must show exactly two versions for the same Patient, first `in-progress` and then `completed`.
3. After the replacement exits, the test checks that the subscription queue has no pending or failed jobs.

Inspect `pending.json` and `result.json` under each `artifacts/medbun-replacement-<id>/` directory for Task, job, and container IDs and timestamps. The command runs all pairs and exits with an error if any pair fails. The [Distributed deployment workflow](../.github/workflows/distributed.yml) saves these reports on Linux AMD64 and ARM64.

This test covers a clean stop with a delayed retry. To run both workers together, [test AWS configuration with Bun and Node](distributed.md#test-aws-configuration-with-bun-and-node). Neither test covers crashes during Bot execution. Before a production switch, [decide whether to pause background jobs](live-switch.md#decide-whether-to-pause-background-jobs).

## Test delete delivery after expunge

The [delete test](../expunge.ts) requires a published Medbun tag matching this checkout's Dockerfile pins. It uses Docker Compose and Buildx to run Medbun and official Node by Linux platform digest.

```sh
bun install --frozen-lockfile --ignore-scripts
bun expunge.ts
```

Each handoff uses a disposable PostgreSQL database and Redis queue. Two Bot subscriptions match each of three synthetic DocumentReferences. The test waits for all six create effects, pauses subscription delivery, and issues version-checked deletes. Dispatch must enqueue six matching jobs before the test changes history.

| Source version | Before replacement | After replacement | Delete Tasks |
| --- | --- | --- | ---: |
| Readable | Completed on attempt 1 | No further delivery | 2 |
| Removed by FHIR `$expunge` | Delayed | Failed after the retry budget ran out | 0 |
| Hidden by a PostgreSQL view for one attempt | Delayed | Completed on attempt 2 | 2 |

The view leaves the original row intact. The test restores access before the new worker starts. This control checks that a transient missing version can recover. Treating every `Not found` as successful delivery would lose that notification.

The probe uses BullMQ to promote delayed retries after replacement. It exercises the worker's attempt limit without measuring the normal backoff time. Each Bot writes a separate Task with the document ID, version, and interaction. No document content goes into the report.

Read `artifacts/medbun-expunge-<id>/result.json` for the image digests, process lifetimes, job outcomes, remaining queue counts, and Bot effects. Compare `final.jobs[].state` from the event stream with `final.failed`, the count of failed records Redis still retains. The [Distributed deployment workflow](../.github/workflows/distributed.yml) uploads these reports for Linux AMD64 and ARM64.

## Test outages and restore a backup

Run the [resilience rehearsal](resilience.md) to interrupt writes, recover each service, and verify a restored database and binary directory. [Compare PostgreSQL recovery on Bun and Node](resilience.md#compare-postgresql-recovery-on-bun-and-node) to see which processes survive and how Docker handles each restart.

## Build and seed

Use a disposable Docker environment and a fresh checkout for each release. The experiment reuses fixed container names, a database volume, and local files. Starting a new version can migrate an existing database. Never point these commands at a deployment. Run them from the repository root.

```sh
bun release.ts build
bun prototype.ts native
docker compose up -d --wait postgres redis
bun prototype.ts start bun 2
bun prototype.ts seed
```

The build checks Bun's version and matches the Medplum version and Git revision against the source pins. The native probe checks bcrypt on both images. Initial startup runs Medplum's schema migrations and definition seed. Allow several minutes. The seed command then creates 500 synthetic Patients, 10,000 Observations, and a trusted VM Bot. It prints `seedComplete`, stops the server, and snapshots the database. Repeating a completed seed command leaves the snapshot unchanged.

This project uses its own `medbun` container names, internal Docker network and database volume. It publishes no ports. The configuration contains fixed synthetic credentials and is intended only for this experiment. Do not connect it to a real database or use patient data.

## Check each runtime

The smoke checks write data. Start with a fresh snapshot. To repeat a run, restore it first. `restore` drops and recreates the synthetic database and clears the dedicated Redis instance. It discards changes made after the snapshot. Snapshot and restore use PostgreSQL 16's [`FILE_COPY` strategy](https://www.postgresql.org/docs/16/sql-createdatabase.html) with the server stopped. These test snapshots do not include binary storage.

```sh
bun prototype.ts start bun 2
bun prototype.ts smoke bun
bun prototype.ts restore
bun prototype.ts start node 2
bun prototype.ts smoke node
```

Each smoke run must print `"passed":12`. The `2` gives startup and compatibility checks two CPUs. The paired benchmark uses 0.5 CPU and the instrumented tests use one CPU.

Three checks exercise the server beyond ordinary request handling.

- **WebSocket delivery.** The smoke test enables WebSocket subscriptions in the synthetic project, binds a socket and waits for the handshake. It then creates a Patient and checks the subscription, notification focus and Patient identifier. A heartbeat alone cannot pass the check.
- **Binary storage.** The client uploads random bytes to the FHIR Binary endpoint and verifies the download against its original checksum. A second project must be unable to read the file. This exercises the local file store. Test external storage and signed URLs separately.
- **Queue retries.** A subscription allows one retry. The first Bot invocation creates an in-progress Task and deliberately throws, so a warning in the server log is expected. The worker normally retries after about 20 seconds. The test allows 60 seconds for completion and checks the history of the same Task for the same Patient. Duplicate Tasks fail the check.

Both images use their default entry points. The controller checks the executable, release, database, and Redis. Bun reports a Node compatibility version in `/healthcheck`. Use the native probe to identify the Bun version.

## Measure

Use the [release benchmark](#review-a-release-benchmark) for same-host comparisons with oha. The local commands below use the original Bun client, which rotates Patients and validates every response body. Keep results from the two clients separate.

The following commands restore the synthetic snapshot repeatedly. Run one experiment at a time. Two controllers would share the same database and container names. Use a quiet machine and record competing work before interpreting performance.

```sh
bun experiment.ts pilot
bun experiment.ts profile
bun experiment.ts measure
bun summarize.ts
```

`measure` runs five pairs and alternates which runtime starts each pair. It restores the database before each trial and writes fresh results under the ignored `artifacts/` directory. The profiler and pilot results are excluded from the measured summary.

## Generate comparison graphics

Use the same images for `prototype.ts native` and `experiment.ts measure`. Keep one release per checkout. Choose a new output directory.

```sh
bun tools/benchmark-data.ts artifacts artifacts/comparison
bun tools/benchmark-charts.ts artifacts/comparison
```

Open `artifacts/comparison/comparison.svg` and `artifacts/comparison/results.md`. The exporter checks every measured response, timing summary, health result, and server exit. It keeps the per-run counters needed to reproduce the chart. Review the [contribution guidelines](../CONTRIBUTING.md) before sharing a run.

Rebuild the [bundled AOT comparison](../benchmarks/2026-12-19-bundled/REPORT.md) with `bun tools/bundled-results.ts`. Add `--check` to verify the published graphics without writing files.

Verify both earlier [cloud comparisons](../benchmarks/2026-12-19/REPORT.md), the [local ARM64 comparison](../benchmarks/2026-12-18/REPORT.md) and the [October experiment](../benchmarks/2026-10-28/REPORT.md) without Docker or changes to the published files.

```sh
for host in benchmarks/2026-12-18/paired benchmarks/2026-12-19/amd64 benchmarks/2026-12-19/arm64; do
  bun tools/benchmark-data.ts --check "$host"
  bun tools/benchmark-charts.ts --check "$host"
done
bun tools/verify-results.ts
```

## Review a release benchmark

The [r1 report](../benchmarks/2026-12-20-r1/REPORT.md#reproduce-the-charts) shows how to verify the homepage charts offline. The [previous release](../benchmarks/2026-12-19-release/REPORT.md#reproduce-the-charts) uses an earlier chart renderer. Use the instructions in each report to preserve the original exports.

After publication, [Benchmarks](../.github/workflows/benchmarks.yml) compares the candidate with its pinned Node.js base. It also looks up the preceding Medbun revision for the same Medplum and Bun versions. For example, r2 runs against r1. If no such release exists, the report shows only the Node.js comparison. Conflicting pins or a failed lookup stop the run.

Each architecture gets one GitHub-hosted VM for all five rounds. AMD64 uses `ubuntu-24.04` and ARM64 uses `ubuntu-24.04-arm`. Odd rounds run Node.js, the previous revision if available, then the candidate. Even rounds reverse that order. Before each trial the runner restores the same PostgreSQL snapshot, clears Redis and starts one server with 0.5 CPU and 2 GiB. The candidate image runs the client throughout.

The client uses [oha](https://github.com/hatoo/oha/releases/tag/v1.17.0) with 16 connections, identity encoding and a fixed synthetic Patient. A separate probe validates a FHIR response before each warmup and measured batch. Every oha request must return HTTP 200. The client reports HTTP latency. Server CPU counters also include the probe and client startup interval. Memory is the working set sampled after the batch.

| Workload | Warmup requests | Measured requests per trial |
| --- | ---: | ---: |
| Patient read | 2,000 | 5,000 |
| Observation search | 500 | 1,500 |
| Three-write transaction | 200 | 500 |
| VM Bot | 200 | 500 |

To repeat a release run, select Benchmarks on `main` and supply the Medplum version and index digest from the [Release](../.github/workflows/release.yml) summary. Pull requests that change the benchmark run a short trial on each architecture without publishing performance results.

Download both artifacts within 30 days. Check `host.txt`, the resolved Dockerfile and `plan.json` for each host. Read `paired.md` for the median and range of changes computed within each round. The Node.js chart and `results.md` compare the two runtime medians. Keep each artifact in its own directory and verify the counters, paired report and chart offline.

```sh
bun benchmark.ts --check path/to/comparison
bun tools/benchmark-charts.ts --check path/to/comparison
```

Shared runners vary. Review all workloads, including regressions and overlapping ranges. Keep each host and version in its own dated comparison. To update the README, submit the results, chart, measurement conditions and updated verification paths in a pull request. A failed benchmark leaves the tested image available.

## Check traces and metrics

The first command restores the synthetic snapshot for each runtime. The second runs a manual span under the image's preload chain, calls the local receiver using a named `node:http` import and checks the outgoing trace header and both exported spans.

```sh
bun telemetry.ts
bun telemetry-canary.ts
```

The local receiver stays on the internal network. It forwards nothing. Inspect `artifacts/node-telemetry.json`, `artifacts/bun-telemetry.json` and the two canary files. The test supplies a random W3C trace parent on an authenticated search. It checks the HTTP route, Express middleware and PostgreSQL and Redis child spans in that trace. It allows 75 seconds for the first metrics export and requires data points for HTTP requests, FHIR reads, searches and Bot executions.

## Run sustained traffic

After seeding, run both runtimes in sequence. Allow about 21 minutes.

```sh
bun telemetry.ts --soak-seconds 600 --clients 4
```

Add `--runtime bun` or `--runtime node` to run just one. The controller accepts 60 to 3,600 seconds and 1 to 16 clients. Each client waits for the response and starts at most five requests per second. Every 20 operations include 12 Patient reads, five ordered Observation searches, two VM Bot calls and a transaction creating three Observations. Searches use a separate group of Patients from writes.

The run fails on a request or validation error, an empty minute, missing workload coverage, a failed readback of the last transaction, an unexpected change in the Observation count, failed telemetry checks or an unclean server exit. OAuth, the trace probe and the three readbacks run outside the timed mix. The test stops the server after requests finish.

Look in `artifacts/soak-bun.json` and `artifacts/soak-node.json` for per-minute and per-workload results. The matching `-resources.json` files sample container working sets and CPU counters about every 30 seconds. Check `-telemetry.json` for decoded exports and `-exit.json` for shutdown. Later runs replace these files. Keep the raw artifacts local.

CI runs 65 seconds per runtime on both architectures for runtime pull requests, changes to the runtime on `main`, and release candidates. Website changes use a separate workflow. Documentation-only edits skip both. A manual [Checks](../.github/workflows/checks.yml) run tests the latest stable tag for 600 seconds per runtime. These checks exercise reliability at a bounded rate. Use a separate capacity test for deployment sizing.

## Stop

```sh
bun prototype.ts stop
```

The command stops this project's containers and retains its database volume, generated binary files and evidence. A later session starts with `docker compose up -d --wait postgres redis`.
