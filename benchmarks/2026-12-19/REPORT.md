# Medplum 5.3.1 on AMD64 and ARM64 cloud VMs

We compared Medbun on Bun 1.5.0 with the official Medplum server on Node.js 24.22.1. Both servers reported `5.3.1-87a80a0`. The [same workflow run](https://github.com/yllaw/medbun/actions/runs/50438442659) tested the published image on two native Ubuntu 24.04 VMs.

| VM | Measured results | Reproduction data |
| --- | --- | --- |
| [AMD64](amd64/host.txt) | [Chart](amd64/comparison.svg) · [All medians and ranges](amd64/results.md) | [Summary](amd64/summary.json) · [Counters](amd64/) |
| [ARM64](arm64/host.txt) | [Chart](arm64/comparison.svg) · [All medians and ranges](arm64/results.md) | [Summary](arm64/summary.json) · [Counters](arm64/) |

[Switch between architectures](https://medbun.org/#benchmarks) to compare Bun and Node.js on each machine. Different CPUs and shared hosting conditions affect absolute performance. These runs cannot isolate the effect of the instruction set or predict the capacity of an EC2 instance.

## AMD64

The [AMD64 runner](amd64/host.txt) reported four Intel Xeon 6975P-C vCPUs. Its sampled one-minute load ranged from 0.02 to 3.16. Both servers used about half a core and were throttled in 94% to 99% of scheduling periods. The client used at most 0.43 of one core.

Medbun served 450.3 Patient reads per second versus 285.6 on Node.js. Its median server CPU time per read was 1.11 ms versus 1.75 ms. Throughput increased in all four workloads. The ranges for transaction and VM Bot p95 latency overlapped.

## ARM64

The [ARM64 runner](arm64/host.txt) reported four Neoverse-N2 vCPUs. Its sampled one-minute load ranged from 0.51 to 3.29. Both servers used about half a core and were throttled in 93% to 99% of scheduling periods. The client used at most 0.38 of one core.

Medbun served 323.2 Patient reads per second versus 213.1 on Node.js. Its median server CPU time per read was 1.56 ms versus 2.35 ms. Throughput increased in all four workloads. Transaction p95 was slightly higher on Bun at 407.5 ms versus 402.1 ms. Both transaction and VM Bot p95 ranges overlapped.

## What ran on each VM

The [benchmark workflow](https://github.com/yllaw/medbun/blob/8aa1421893054023e454e7d7aa082f7797ff00cc/.github/workflows/benchmarks.yml) checked that the container matched the host architecture and that its base image and source revision matched the [release pins](https://github.com/yllaw/medbun/blob/8aa1421893054023e454e7d7aa082f7797ff00cc/Dockerfile). Both jobs pulled the same multi-platform image index.

```text
ghcr.io/yllaw/medbun@sha256:c78c4be0719fe8ce7f1da1f1634e3f91ca0724aeb167fec3d139353fd396256a
```

Each VM ran the [client](https://github.com/yllaw/medbun/blob/819a2d66f1f0e1dc95610f569ad1eb3f6c4ec406/bench.mjs), one server at a time, PostgreSQL 16 and Redis 7 on an isolated Docker network. Each server had 0.5 CPU and 2 GiB with telemetry disabled. The client had one CPU, PostgreSQL two and Redis half a CPU. This setup measures the local application stack. It excludes internet latency, TLS termination, external storage and managed database connections.

The [experiment](https://github.com/yllaw/medbun/blob/819a2d66f1f0e1dc95610f569ad1eb3f6c4ec406/experiment.py) restored a snapshot of 500 synthetic Patients and 10,000 Observations, cleared Redis and started a fresh server for each trial. Node.js ran first in pairs 1, 3 and 5. Bun ran first in pairs 2 and 4. Sixteen concurrent clients each waited for a response before starting another request.

| Workload in order | Warmup per trial | Timed per trial | Response check |
| --- | ---: | ---: | --- |
| Patient read | 2,000 | 5,000 | Requested ID |
| Observation search | 500 | 1,500 | 20 matching resources in descending date order |
| Transaction | 200 | 500 | All three writes succeeded |
| VM Bot | 200 | 500 | Expected count and sum |

The exporter checked all timed responses, sample percentiles, readiness and clean exits before saving sanitized counters. Each host contributed 75,000 timed requests across 40 batches. All trials are included.

## Reading the charts

- Throughput counts validated requests per second. Each three-write transaction counts once.
- CPU time divides the change in the server container's CPU counter by completed requests. The counter also includes some setup and background work.
- Memory is the server working set sampled after each batch. Short-lived peaks can fall between samples.
- Each latency figure is the median of five batch percentiles measured through response validation. A closed-loop workload can hide queueing under fixed-rate traffic.

Ratios use unrounded medians. “Too close” means the observed ranges overlap. We did not test statistical significance. The website keeps a common scale per metric when switching architectures. The downloadable charts show the full range for each host.

## Reproduce the measurements

Follow the [cloud run instructions](../../docs/run.md#review-a-release-benchmark) with the digest above. To verify the committed data and charts offline, run these commands from the repository root.

```sh
for host in benchmarks/2026-12-19/amd64 benchmarks/2026-12-19/arm64; do
  bun tools/benchmark-data.ts --check "$host"
  bun tools/benchmark-charts.ts --check "$host"
done
```

The [earlier Apple M1 Max measurements](../2026-12-18/REPORT.md) remain available separately.
