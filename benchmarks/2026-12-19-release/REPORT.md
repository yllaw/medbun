# Medbun 5.3.1-bun1.5.0-bundled-aot on Linux

[Benchmark run, 19 December 2026 UTC](https://github.com/yllaw/medbun/actions/runs/50461448708) · [Benchmark code](https://github.com/yllaw/medbun/tree/24b8a6485b152088944ebcead9f7feb89c71fc0f) · [Image pins](amd64/Dockerfile) · [Next release run](../2026-12-20-r1/REPORT.md)

This run compared the published Medbun image below with its official Node.js 24.22.1 base. Both serve Medplum 5.3.1 at [87a80a0](https://github.com/medplum/medplum/commit/87a80a0c8fdbbb35d6d8c080f522f382e610203a). Medbun uses bundled Bun 1.5.0 AOT. The [AOT study](../2026-12-19-bundled/REPORT.md) from the same day used a separate experimental build and included a third runtime.

```text
ghcr.io/yllaw/medbun@sha256:3a690b7cf0f997b82db09df607250f88741f4e36278de18e4458130be9bf271a
```

## Results

| Median throughput in valid requests/s | AMD64 Medbun | AMD64 Node.js | ARM64 Medbun | ARM64 Node.js |
| --- | ---: | ---: | ---: | ---: |
| Patient read | 290.7 | 188.7 | 319.2 | 226.3 |
| Observation search | 223.4 | 136.3 | 252.0 | 163.5 |
| Three-write transaction | 64.0 | 44.4 | 63.8 | 45.2 |
| VM Bot | 86.8 | 66.5 | 95.8 | 67.3 |

- [AMD64 chart](amd64/comparison.svg) · [All medians and ranges](amd64/results.md) · [AMD EPYC 7763](amd64/host.txt)
- [ARM64 chart](arm64/comparison.svg) · [All medians and ranges](arm64/results.md) · [Neoverse-N2](arm64/host.txt)

Both four-vCPU GitHub-hosted VMs ran five pairs of trials with 16 clients, 0.5 CPU and 2 GiB per server and telemetry off. Node.js started first in odd pairs and Medbun in even pairs. We restored 500 synthetic Patients and 10,000 Observations for each trial and used the [same warmups, request counts and validation as r1](../2026-12-20-r1/REPORT.md#method). All 150,000 measured requests passed validation. We kept every trial.

Compare medians within a VM. The one-minute host load before batches ranged from 0.34 to 3.51 on AMD64 and 0.14 to 2.44 on ARM64. The AMD64 processor changed in the next run. Working set samples after each batch can miss memory peaks.

## Reproduce the charts

The original SVGs express memory differences as percentages. To check the archived files with Bun 1.5.0, use the chart renderer from the benchmark commit. Run these commands at the repository root with that commit in your Git history.

```sh
renderer=$(mktemp -d)
git archive 24b8a6485b152088944ebcead9f7feb89c71fc0f tools/benchmark-charts.ts summarize.ts | tar -xf - -C "$renderer"
for host in benchmarks/2026-12-19-release/amd64 benchmarks/2026-12-19-release/arm64; do
  bun tools/benchmark-data.ts --check "$host"
  bun "$renderer/tools/benchmark-charts.ts" --check "$host"
done
```
