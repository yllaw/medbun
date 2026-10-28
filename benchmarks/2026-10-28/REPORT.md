# Medplum on Bun: prototype and benchmark

**28 October 2026 .  Medplum 5.2.9, Node 24.22.1, Bun 1.4.4**

## Verdict

**The Medplum server runs on Bun without source patches, and the measured FHIR API results justify further qualification. A production migration is not yet justified.** The main concrete compatibility gap is automatic OpenTelemetry tracing. The exact performance uplift also needs a repeat on quiet hardware matching the deployment.

The independent project runs Medplum's HTTP API, background workers, Redis subscription dispatch and trusted VM Bots on Bun. It preserves the official Medplum application, dependency versions and operating-system image. Node remains available for the controlled baseline, load generator and diagnostic helpers; upstream builds and AWS Lambda runtimes were not migrated.

## Measured results

Each cell is the **median of five runs**, with the full range in brackets. Both runtimes received the same 0.5 CPU / 2 GiB server limits, restored synthetic database, warmup, and 16 concurrent clients. These are completed, validated server requests per second.

| Workload | Node requests/s [range] | Bun requests/s [range] | Observed median change | Median p95 latency, Node → Bun |
|---|---:|---:|---:|---:|
| Read a cached Patient | 295.7 [278.8 to 305.7] | 439.6 [348.2 to 459.0] | +48.7% | 98.6 → 93.6 ms |
| Search 20 Observations by patient, sorted by date | 189.7 [130.5 to 210.7] | 310.3 [222.1 to 317.1] | +63.6% | 106.0 → 96.4 ms |
| Atomic transaction creating 3 Observations | 51.5 [30.3 to 53.3] | 71.9 [54.3 to 74.7] | +39.6% | 518.5 → 305.2 ms |
| Small trusted VM Bot invocation | 73.3 [35.4 to 77.3] | 67.7 [49.1 to 69.5] | −7.7% | 298.4 → 365.3 ms |

**75,000 measured requests; zero HTTP/payload/transaction validation failures.** Transaction throughput counts bundles, each containing three writes. The last trial left exactly 500 Patients and 12,100 Observations: the initial 10,000 plus 600 warmup and 1,500 measured writes. All ten measured server processes stopped with exit code 0 and no OOM kill.

The Bot result does not establish a reliable regression: its ranges overlap substantially, and host contention was severe in later runs. It establishes that this experiment did **not** demonstrate a general Bot speedup. The Bot performs trivial arithmetic; real Bots and AWS Lambda execution require separate tests.

The FHIR throughput direction was consistent across all five pairs. Patient gains per pair ranged from 24% to 58%, search from 47% to 70%, and transactions from 35% to 79%. Nevertheless, the exact percentages above should be treated as provisional, especially writes: they come from a shared Mac with varying contention. This is not a prediction of application UI latency, production capacity, or AWS savings.

### CPU and memory

| Workload | Approximate server CPU ms/request, Node → Bun | Sampled server working set MiB, Node → Bun |
|---|---:|---:|
| Patient read | 1.69 → 1.14 | 575 → 352 |
| Observation search | 2.65 → 1.65 | 597 → 375 |
| Three-write transaction | 9.73 → 7.08 | 585 → 347 |
| VM Bot | 7.01 → 7.51 | 587 → 397 |

These are medians across runs. Working set is Docker cgroup usage minus inactive file cache, sampled after each workload; it is neither process RSS nor a proven peak-memory requirement. CPU counters bracket the client invocation and include its one OAuth setup request plus small background work outside the exact request timer.

The main limiter was the server's 0.5 CPU quota: measured server use stayed around 0.50 cores, with roughly 92 to 98% of scheduling periods throttled. The load generator stayed below 0.44 of its 1 CPU, PostgreSQL below 0.57 of its 2 CPUs, and Redis below 0.09 of its 0.5 CPU. PostgreSQL statement counters show real searches and writes. Separate profiles show request/cache parsing, Redis command handling, HTTP writes, garbage collection and Medplum repository work; they were excluded from the measurements. Relevant upstream source includes `packages/server/src/fhir/repository/resource-cache.ts:73`, `row-builder.ts:58`, and `fhir/repo.ts:2947`.

For this workload, Bun reduced the measured FHIR CPU cost per request by approximately 27 to 38%. That can be useful for API headroom. A fixed-size Fargate task would still cost the same; savings require a justified change in capacity, task count or scaling. End-user impact depends on how much time the actual request spends in Medplum versus network, database, the client application and external services.

## Compatibility findings

Both runtimes passed the same nine end-to-end checks:

1. OAuth client credentials and an authenticated Patient read.
2. Rejection of unauthenticated access.
3. Rejection of invalid FHIR.
4. Correctly filtered and ordered Observation search results.
5. Three successful transaction writes, read back after completion.
6. Atomic rollback when a transaction entry fails.
7. Execution of a trusted VM Bot loaded from binary storage.
8. A Redis/BullMQ subscription triggering a Bot that persists a Task.
9. Denial of access to the Patient from a second project.

The shipped native **bcrypt 6.0.0** module successfully hashed and verified synthetic passwords on both runtimes. The shared dependencies also include Express 5.3.0, pg 8.23.1, ioredis 5.8.2, BullMQ 6.3.15 and ws 8.22.0. Listing a version does not imply every API in that package was tested; WebSocket flows, for example, were not tested.

No Medplum source patch was necessary in the original experiment. The Dockerfile adds the official Bun binary to the pinned official Medplum image. The launcher selects `node` or `bun`; Bun uses `--preload` for Medplum's instrumentation initializer, while Node retains the upstream ESM instrumentation loader. The reference checkout remains unchanged at commit `fa6bada6199129cc62d1913646f7b5eb4e6ab228`.

Medplum's health endpoint reports `process.version`, so under Bun it displayed the Node compatibility version `v26.3.0`. The actual runtime was **Bun 1.4.4**, confirmed through the invoked executable and `process.versions.bun` in the native-module probe.

### Concrete gap: automatic tracing

With OTLP tracing configured to an internal collector, the same four 30-request workloads completed successfully on both runtimes. Node exported **124 HTTP, 894 Express, 931 PostgreSQL and 2,158 ioredis spans**. Bun exported **zero automatic spans**. The collector reported no decode errors.

A separate manually created canary span exported successfully on **both** runtimes. This confirms that Bun can use the SDK/export transport in this setup; the missing automatic instrumentation is not simply an unreachable collector. The canary run also logged exporter retry warnings; the actual received canary spans are the positive-control evidence. Metrics parity was not established by these short checks.

This is consistent with Bun's documented gaps in Node module-loader hooks. It is a production qualification blocker for observability parity. The performance comparison itself had **telemetry disabled on both runtimes**, verified from Medplum's initializer configuration path, so it does not compare an instrumented Node server with an uninstrumented Bun server. Instrumented production performance remains unmeasured. See [Bun's current Node compatibility documentation](https://bun.com/docs/runtime/nodejs-compat) and the [Medplum instrumentation source](https://github.com/medplum/medplum/blob/v5.2.9/packages/server/src/otel/instrumentation.ts).

## Method, noise and limits

- **Hardware:** Linux ARM64 containers on a 10-core Apple Silicon Mac, Docker 29.4.2 with 10 CPUs and approximately 7.75 GiB available to its VM. The host has 64 GiB. This does not establish performance on the deployment's CPU architecture.
- **Data:** 500 synthetic Patients and 10,000 Observations, with custom `example.test` codes. No real patient data or production credentials. PostgreSQL 16.14 and Redis 7.4.9; exact image digests are recorded.
- **Configuration:** identical production build, dependencies, database pool of 20, enabled default workers, strict project mode, transaction-bundles feature, default audit behavior, and local binary storage. Database/cache/network/services belong only to this prototype. No published ports or outbound network access.
- **Repetition:** five counterbalanced pairs: Node/Bun, Bun/Node, Node/Bun, Bun/Node, Node/Bun. Restore the database and clear the dedicated Redis before each trial. Fixed work and fixed warmup are specified in [methodology](../../docs/methodology.md). All results are retained.
- **Contention:** sampled one-minute host load ranged from **4.1 to 136.4**. Later trials were affected by host CPU/filesystem activity. Process-name inspection found host Node, filesystem events, virtualization and XProtect activity; no other sessions were interrupted. The measurements are sufficient for a promising prototype signal, but **production adoption and a precise uplift estimate remain inconclusive** until a quieter repeat.
- **Coverage limits:** these are complete Medplum HTTP paths, not complete application user journeys. No cloud storage, TLS/load balancer, Lambda, email, paid inference, external integration, WebSocket, long soak, full upstream regression suite, production telemetry parity or live migration test was performed. Local VM Bot file storage is particularly different from a cloud deployment.
- **Corrections before measurement:** the initial rollback check revealed the synthetic project's missing `transaction-bundles` feature. The behavior reproduced on Node; enabling the documented feature fixed both. No performance samples from that setup enter the report. The metrics validator was tested red first (missing implementation), then green; all three validator tests pass.

Medplum documents that transaction-shaped bundles fall back to independent batch execution when the feature is absent. The corrected fixture follows that requirement. See [Medplum transaction documentation](https://www.medplum.com/docs/fhir-datastore/fhir-batch-requests) and its [load-testing guidance](https://www.medplum.com/docs/self-hosting/load-testing).

## Recommendation and update strategy

1. **Keep this small image overlay as the prototype.** A maintained source fork is currently unnecessary. A release update can change the upstream image/tag/digest without merging application patches, provided qualification passes again.
2. **Resolve automatic tracing before production use.** Prefer an upstream Bun/OpenTelemetry compatibility fix or a clearly maintained instrumentation integration. Re-test HTTP, Express, database, cache and queued trace propagation, then benchmark with equivalent instrumentation.
3. **Repeat on quiet hardware matching the target deployment**, with a representative traffic mix and realistic FHIR data size. Measure complete application requests, CPU, p95/p99, errors and memory over a sustained run. Include the real storage and integration paths using synthetic data. This requires a separately authorized deployment/environment if cloud resources are used.
4. **Require release regression and soak coverage before a staged rollout**, including authentication, tenant isolation, rollback, queue retries, streaming/WebSockets, shutdown under in-flight work, native modules and dependency upgrades. Retain the exact upstream Node image as rollback.

A mirror can keep code current, but cannot establish that each Medplum update still behaves correctly on Bun. Automate compatibility qualification for version bumps; do not automatically promote every mirrored release. The expected upside is lower FHIR API CPU use and more capacity per task. A uniform platform speedup has not been established.

## Published evidence

The sibling JSON files contain all 40 measured request batches, the ten trials, and the full summary. The resource snapshots preserve CPU and memory counters and omit Docker container identifiers and network metadata. The environment file omits private repository and account context. No measured values were changed. Container keys were renamed from the original prototype namespace to `medbun` for replay with the public scripts.

The compatibility checks ran before publication. The local publication check separately verifies the renamed project. No new performance result is implied by packaging the project.
