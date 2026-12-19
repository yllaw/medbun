# medbun

Medbun builds and runs the Medplum server with **Bun 1.5**. It tracks stable upstream releases until Medplum ships its own Bun server. It keeps the upstream application code, API, migrations, workers, configuration, and dependencies.

**For staging with synthetic data.** Medplum 5.3.1 passed all nine local checks on Bun 1.5.0 and on the official Node image. Express tracing is missing on Bun. Metrics, sustained load, and production recovery still need qualification. See the [self-hosting assessment](docs/self-hosting.md) for evidence and rollout criteria. The Compose project here is an isolated test environment with fixed credentials.

## Build the server

Use Docker with BuildKit, Compose v2 or later, and Python 3.10 or later. You do not need to install Bun or npm dependencies on the host.

```sh
git clone https://github.com/yllaw/medbun.git
cd medbun
python3 release.py build
python3 release.py image
```

The [Dockerfile](Dockerfile) pins the Medplum source commit and archive checksum, the matching official server image, and the Bun image. It compares the server package manifests, then compiles the upstream server and OpenTelemetry entry points with `bun build --target=bun`. Compilation runs offline. The final image keeps Medplum's production packages, native modules, assets, and non-root user. Bun starts the server and preloads the telemetry initializer.

[Use the image in an existing Medplum stack](docs/self-hosting.md#try-the-image-in-staging) or [run the local comparison](docs/run.md). The comparison uses the original upstream image for Node. The web app, SDKs, and remote Bot runtimes stay upstream.

## Follow upstream maintenance

```sh
python3 release.py sync
git diff -- Dockerfile
python3 release.py build
```

`sync` requires Git and Docker Buildx. It selects the highest stable Medplum version tag. Use `python3 release.py sync --version X.Y.Z` for a specific release. It resolves the tag, verifies the source package version, and updates the source and image pins together. It leaves Bun pinned separately. Review the release notes and [run the compatibility checks](docs/run.md) before adopting an update.

[CI](.github/workflows/checks.yml) verifies the pinned release on pushes and pull requests. The weekly and manual jobs try the latest stable release in a disposable checkout. They show the Dockerfile diff and flag any change for review. They cannot push, publish images, or deploy.

## Historical benchmark

The published comparison used Medplum 5.2.9 and Bun 1.4.4 with the original upstream bundle. Its performance results apply only to that experiment. See the [report](benchmarks/2026-10-28/REPORT.md) and [methodology](docs/methodology.md).

```sh
node --test metrics.test.mjs
python3 tools/verify-results.py
```

<details>
<summary>October 2026 measurements and compatibility checks</summary>

The first experiment compared Medplum **5.2.9**, Node **24.22.1** and Bun **1.4.4** on Linux ARM64 containers. Each server had **0.5 CPU and 2 GiB**, with the same configuration and dependencies. The dataset contained 500 synthetic Patients and 10,000 Observations.

Five counterbalanced pairs completed **75,000 measured requests with zero validation failures**. Each workload used 16 concurrent clients. Each table gives the median of five runs. Brackets contain the minimum and maximum across runs.

The Mac was shared with other work. Its sampled one-minute load ranged from **4.1 to 136.4** on ten logical CPUs. Later trials experienced severe contention. All trials are retained. These observations justify further controlled testing, but the exact deltas are provisional and do not predict production performance.

### Throughput

Higher is better. Units are completed, validated requests per second. One transaction request creates three Observations.

| Workload | Node requests/sec [min, max] | Bun requests/sec [min, max] | Observed median change |
|---|---:|---:|---:|
| Patient read | 295.7 [278.8, 305.7] | 439.6 [348.2, 459.0] | +48.7% |
| Observation search | 189.7 [130.5, 210.7] | 310.3 [222.1, 317.1] | +63.6% |
| Three-write transaction | 51.5 [30.3, 53.3] | 71.9 [54.3, 74.7] | +39.6% |
| Small VM Bot | 73.3 [35.4, 77.3] | 67.7 [49.1, 69.5] | -7.7% |

The Bot ranges overlap. The lower Bun median does not establish a reliable regression, and this experiment does not demonstrate a Bot speedup.

### Sampled memory

Lower is better. Units are MiB. The measurement is the container's **working set**, calculated as cgroup memory usage minus inactive file cache, sampled after each workload. It is not peak memory or process RSS. A long-running memory test has not been completed.

| Workload | Node MiB [min, max] | Bun MiB [min, max] | Lower median on Bun |
|---|---:|---:|---:|
| Patient read | 574.6 [554.9, 594.4] | 351.9 [348.3, 392.8] | 38.8% |
| Observation search | 597.5 [580.7, 608.2] | 375.5 [371.0, 415.8] | 37.2% |
| Three-write transaction | 584.5 [572.9, 597.4] | 346.8 [342.6, 390.4] | 40.7% |
| Small VM Bot | 586.6 [521.5, 599.5] | 396.8 [355.9, 405.6] | 32.3% |

### CPU per request

Lower is better. Units are server CPU milliseconds per completed request. Resource counters bracket each client invocation and include one OAuth setup request and a small amount of background work outside the request timer.

| Workload | Node CPU ms [min, max] | Bun CPU ms [min, max] | Observed median change |
|---|---:|---:|---:|
| Patient read | 1.69 [1.63, 1.79] | 1.14 [1.09, 1.44] | -32.9% |
| Observation search | 2.65 [2.38, 3.87] | 1.65 [1.60, 2.27] | -37.8% |
| Three-write transaction | 9.73 [9.46, 16.22] | 7.08 [6.89, 9.33] | -27.2% |
| Small VM Bot | 7.01 [6.55, 13.99] | 7.51 [7.31, 10.23] | +7.1% |

The server's 0.5 CPU quota was the main limiter. It used about 0.50 cores, and roughly 92% to 98% of scheduling periods were throttled. The load generator stayed below 0.44 of its 1 CPU. PostgreSQL stayed below 0.57 of its 2 CPUs, and Redis below 0.09 of its 0.5 CPU.

Lower CPU cost can provide more API capacity. It does not reduce the price of an unchanged container or establish the speed of a complete application workflow.

### Latency

Lower is better. Units are milliseconds. These are medians of each run's percentiles, not percentiles pooled across all requests. The closed-loop experiment does not correct coordinated omission and is not an SLA test.

| Workload | Node p50 | Bun p50 | Node p95 | Bun p95 | Node p99 | Bun p99 |
|---|---:|---:|---:|---:|---:|---:|
| Patient read | 20.7 | 8.9 | 98.6 | 93.6 | 191.7 | 103.8 |
| Observation search | 89.9 | 65.5 | 106.0 | 96.4 | 615.8 | 103.4 |
| Three-write transaction | 294.4 | 204.8 | 518.5 | 305.2 | 884.1 | 381.5 |
| Small VM Bot | 198.9 | 212.4 | 298.4 | 365.3 | 792.0 | 517.4 |

[Full report](benchmarks/2026-10-28/REPORT.md) · [Numerical summary](benchmarks/2026-10-28/summary.json) · [All measured batches](benchmarks/2026-10-28) · [Methodology](docs/methodology.md)

### Compatibility in the initial experiment

Both runtimes passed nine synthetic end-to-end checks covering authenticated reads through OAuth, denied unauthenticated access, invalid FHIR, ordered searches, persisted transaction writes, rollback, VM Bots, queued subscriptions and project isolation.

The shipped native bcrypt 6.0.0 module also hashed and verified synthetic passwords on both runtimes. All ten measured server processes stopped with exit code zero and no OOM kill. Shutdown with in-flight work was not tested.

### Automatic tracing in October 2026

A separate check sent the same four 30-request workloads to both runtimes with telemetry enabled. Node exported 124 HTTP spans, 894 Express spans, 931 PostgreSQL spans and 2,158 Redis spans. Bun exported zero automatic spans. A manually created span reached the collector on both runtimes.

The SDK/export transport works in that positive control. Automatic instrumentation still needs investigation. Bun documents missing or inactive Node loader hooks in its [Node compatibility reference](https://bun.com/docs/runtime/nodejs-compat). Metrics parity has not been established.

**The performance comparison disabled telemetry on both runtimes.** Instrumented production performance is unmeasured. Do not interpret successful API calls as proof of observability parity.

</details>

See [CONTRIBUTING.md](CONTRIBUTING.md) for checks and benchmark submissions.

## License and attribution

medbun is licensed under [Apache-2.0](LICENSE). The project includes attribution in [NOTICE](NOTICE) and the [upstream Medplum notice](third-party/medplum-NOTICE.txt). Medplum, Bun and the downloaded Docker dependencies retain their respective licenses. Medplum source and Docker image binaries are not vendored in this repository.
