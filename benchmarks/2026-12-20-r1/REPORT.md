# Medbun 5.3.1-bun1.5.0-r1 on Linux

[Release](https://github.com/yllaw/medbun/releases/tag/5.3.1-bun1.5.0-r1) · [Benchmark run, 20 December 2026 UTC](https://github.com/yllaw/medbun/actions/runs/50561945559) · [Benchmark code](https://github.com/yllaw/medbun/tree/a0115e9ce20a6518bd4b065152d9f46e4021e37b) · [Image pins](amd64/Dockerfile)

We compared the published image below with its official Medplum 5.3.1 base. Both serve Medplum revision [87a80a0](https://github.com/medplum/medplum/commit/87a80a0c8fdbbb35d6d8c080f522f382e610203a). Medbun uses bundled Bun 1.5.0 AOT and the official image uses Node.js 24.22.1.

```text
ghcr.io/yllaw/medbun@sha256:711b081f45f4ed02d321834fa62c03bc51c3eb97f37edf97e95bf79fcc6b9a9a
```

## Results

The largest throughput difference was **1.79×** on AMD64 Observation searches, with 354.8 valid requests per second on Medbun and 198.0 on Node.js. The largest difference in sampled server memory came after AMD64 transactions. The median working sets were 94.8 and 655.2 MiB respectively, a reduction of **85.5%** (86% rounded).

| Three-write transactions | Medbun requests/s | Node.js requests/s | Server CPU time per request vs Node.js | Medbun p95 | Node.js p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| [AMD64](amd64/results.md) | 100.2 | 62.8 | −36.9% | 195.9 ms | 304.4 ms |
| [ARM64](arm64/results.md) | 58.6 | 39.9 | −31.7% | 320.8 ms | 488.6 ms |

- [AMD64 chart](amd64/comparison.svg) · [All medians and ranges](amd64/results.md) · [Intel Xeon 6975P-C](amd64/host.txt)
- [ARM64 chart](arm64/comparison.svg) · [All medians and ranges](arm64/results.md) · [Neoverse-N2](arm64/host.txt)

Compare runtimes within a host. The [previous release run](../2026-12-19-release/REPORT.md) used an AMD EPYC 7763 on AMD64. Even on ARM64, where the processor model matched, both servers completed fewer transactions per second in this run. The change in ratios alone cannot tell us whether r1 improved performance. The [three-runtime AOT study](../2026-12-19-bundled/REPORT.md) measured JIT and AOT separately.

## Method

Each four-vCPU GitHub-hosted VM ran the client, PostgreSQL, Redis and one server at a time. We limited the server to 0.5 CPU and 2 GiB with telemetry off. Before each trial we restored the same database of 500 synthetic Patients and 10,000 Observations and cleared Redis. Node.js ran first in pairs 1, 3 and 5. Medbun ran first in pairs 2 and 4.

Sixteen clients each waited for a response before sending another request. Each trial ran the workloads in the order below, with a separate warmup before each measurement.

| Workload | Warmup requests | Measured requests per trial |
| --- | ---: | ---: |
| Patient read | 2,000 | 5,000 |
| Observation search returning 20 entries | 500 | 1,500 |
| FHIR transaction creating three Observations | 200 | 500 |
| VM Bot execution | 200 | 500 |

All 75,000 measured requests per VM passed response validation, **150,000 across both hosts**. We kept all ten trials per host. Latency includes client-side validation. We compare the unrounded medians of five trials per runtime. The ranges show observed minima and maxima. “Too close” marks overlapping ranges.

## Limits

The server hit its CPU quota in roughly 95–100% of scheduling periods during measurement. The one-minute host load before batches ranged from 0.22 to 1.51 on AMD64 and 0.42 to 2.44 on ARM64. These shared VMs model a CPU-constrained deployment. Network latency, different data sizes and instrumented workloads can change the results.

Memory is the server container's working set after each batch, calculated as usage minus inactive file cache. Samples can miss peaks and exclude PostgreSQL, Redis and the client.

## Reproduce the charts

Run from the repository root with Bun 1.5.0. The first check rebuilds each summary from the exported counters. The second compares the SVG and Markdown with that summary. Neither requires Docker.

```sh
for host in benchmarks/2026-12-20-r1/amd64 benchmarks/2026-12-20-r1/arm64; do
  bun tools/benchmark-data.ts --check "$host"
  bun tools/benchmark-charts.ts --check "$host"
done
bun test --aot build_site.test.ts
```

See the [run guide](../../docs/run.md#review-a-release-benchmark) to collect a fresh pair of measurements.
