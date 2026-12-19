# Medplum 5.3.1 on Bun and Node.js

In this CPU-limited test, Medbun served a median 437.2 Patient reads per second against 289.5 for the official image. The five-run ranges were 421.0 to 449.2 and 261.8 to 307.1, respectively. Observation searches and three-write transactions also had higher throughput on Bun. The sampled working set was smaller for every workload.

VM Bot throughput was inconclusive. The ranges overlapped and median CPU cost differed by just 0.1%. Median Bot latency was higher on Bun at 188.2 ms versus 175.6 ms. The table includes all workloads, including results that favor Node.js.

[![Paired throughput, server CPU, memory and p95 latency measurements](paired/comparison.svg)](paired/results.md)

[All values and ranges](paired/results.md) · [Summary JSON](paired/summary.json) · [Per-run counters](paired/) · [Run it yourself](../../docs/run.md#measure)

## What changed

We compared the official Node.js 24.22.1 server with Medbun on Bun 1.5.0. Both reported Medplum `5.3.1-87a80a0`. Medbun compiled the upstream server and instrumentation entry points with Bun. The official image supplied the production dependencies and native modules for both. The comparison includes both compiler and runtime effects.

The [tested Dockerfile](https://github.com/yllaw/medbun/blob/856d504470f0e86805990bc4651e98fd7c1b6ff0/Dockerfile) pins the [Medplum source](https://github.com/medplum/medplum/tree/87a80a0c8fdbbb35d6d8c080f522f382e610203a) and both image digests. We used the same [synthetic settings](../../server-config.json) and [database images](../../compose.yaml). No OTLP endpoints were configured. The [instrumented reliability tests](../../docs/self-hosting.md#sustained-traffic) used a separate workload with a rate limit.

## Test design

The host was an Apple M1 Max with ten CPU cores and 64 GiB of RAM. Docker Desktop ran Linux ARM64 containers with ten virtual CPUs and 7.75 GiB of shared memory.

| Container | CPU limit | Memory limit |
| --- | ---: | ---: |
| Server | 0.5 | 2 GiB |
| PostgreSQL 16 | 2 | 1 GiB |
| Redis 7 | 0.5 | 256 MiB |
| Node.js client | 1 | 512 MiB |

Before each trial, we restored the same 500 synthetic Patients and 10,000 Observations, cleared the isolated Redis instance, and started a fresh server. We ran Node first in pairs 1, 3, and 5. Bun ran first in pairs 2 and 4. Only one benchmark server ran at a time.

Sixteen clients used a closed loop. Each client waited for the response before sending another request. The [client](https://github.com/yllaw/medbun/blob/819a2d66f1f0e1dc95610f569ad1eb3f6c4ec406/bench.mjs) checked the status and content of each response. Each workload had a separate warmup before the measured batch.

| Workload in execution order | Warmup | Measured | Validation |
| --- | ---: | ---: | --- |
| Patient read | 2,000 | 5,000 | Requested Patient ID |
| Observation search | 500 | 1,500 | 20 matching Observations in descending date order |
| Transaction | 200 | 500 | Three successful Observation writes per request |
| VM Bot | 200 | 500 | Stored JavaScript returned the expected count and sum |

All 75,000 timed requests passed validation across 40 batches. All ten server processes exited cleanly. We checked the Observation table after each trial. Each contained 12,100 rows, including 600 warmup writes and 1,500 measured writes. All trials are included.

## Interpreting the results

Each bar shows the median of five trials. White marks show the minimum and maximum. Every panel uses a shared zero baseline. The [tables](paired/results.md) also report p50 and p99. Each percentile is the median of the five corresponding batch percentiles. A percentage compares the two medians before rounding.

- **Throughput** counts successful, validated requests per timed second. One transaction counts as one request. OAuth setup, startup, and warmup are outside the timer.
- **CPU time** divides the increase in the server container's CPU counter by validated requests. The counters bracket the client invocation, including OAuth and some background work.
- **Memory** samples the server's working set after each batch. It subtracts inactive file cache from cgroup usage. Short-lived peaks can fall between samples.
- **Latency** measures each request through response validation. These closed-loop results cannot predict queueing under a fixed arrival rate.

The server CPU quota limited throughput. Both servers used about half a core. They were throttled in 85% to 100% of scheduling periods. The client used less than 0.39 of one CPU. PostgreSQL used less than 0.64 of two CPUs and Redis less than 0.09 of half a CPU. The resource counters include a little work outside the client timer, so inferred core use can slightly exceed the quota.

For a Patient read, the median server cost was 1.14 CPU milliseconds on Bun and 1.73 on Node.js. A half-core budget allows about 500 CPU milliseconds each second. Dividing by the cost per read gives about 439 and 289 reads per second, close to the observed rates. CPU cost and throughput share the same time window, so these figures describe the same constraint.

The Mac also ran desktop applications, filesystem indexing, and other containers. Its sampled one-minute load ranged from 16.2 to 30.2 on ten logical CPUs. Alternating the order reduces drift but cannot remove contention. Treat the exact differences as provisional. Repeat the test on quiet hardware with your deployment settings before forecasting capacity or cost.

## Reproduce the chart

Follow the [build, seed, and measurement steps](../../docs/run.md). Use the same release for the native probes and the benchmark. The [exporter](../../tools/benchmark-data.ts) checks the local client samples, resource counters, and exit records. It publishes the numbers needed for summary replay without host identities, container IDs, or response bodies.

From the repository root, verify the published counters and graphics without Docker.

```sh
bun tools/benchmark-data.ts --check benchmarks/2026-12-18/paired
bun tools/benchmark-charts.ts --check benchmarks/2026-12-18/paired
```

The [October experiment](../2026-10-28/REPORT.md) used Medplum 5.2.9 and a different build. Keep the two comparisons separate.
