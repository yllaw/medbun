# Bundled AOT on native Linux runners

[Study](https://medbun.org/aot/) · [AMD64](amd64/results.md) · [ARM64](arm64/results.md) · [Workflow](https://github.com/yllaw/medbun/actions/runs/50457276456) · [Exact experiment](https://github.com/yllaw/medbun/tree/2565e5f59002377199f99311a35d86156912fb42)

We compared Medplum 5.3.1 (87a80a0) on Node.js 24.22.1, Bun 1.5.0 JIT and bundled Bun 1.5.0 AOT. Each VM ran all six permutations of the three servers. Each server had 0.5 CPU and 2 GiB. We restored the same seeded database for each trial after migrations finished. Each workload used 16 concurrent clients after a separate warmup. We measured 5,000 Patient reads, 1,500 Observation searches, 500 transactions and 500 VM Bot executions per trial. Each transaction created three Observations. All 270,000 requests passed and we checked 54,000 persisted Observations. Telemetry was checked separately before measurement.

The first line of each host.txt identifies the experiment commit, run, platform and **base** image. The following lines record the processor, three tested image IDs and entry points, compiled program checksum and database migration state. The experiment layered the bundled program onto the matched JIT image. The release builds it directly from the pinned dependency tree and aligns tracing options with upstream. These numbers describe the experiment, not an independent measurement of the published digest.

## Reproduce the charts

Each trials.jsonl contains the 18 measured trials for that machine in execution order. Each line preserves the original aggregate counters, percentiles and database checks from the workflow with the per-request timing array removed. The charts use the median of six runs per runtime. White marks show the observed range. Memory is a sample of the server working set after each batch and can miss peaks. The study includes JIT as a third series. Compare within a machine. The two VMs have different hardware and share infrastructure with other workloads.

```sh
bun tools/bundled-results.ts --check
bun test --aot build_site.test.ts
```

Omit `--check` to regenerate both SVG and Markdown files. The [earlier JIT comparison](../2026-12-19/REPORT.md) used a different protocol. The [first AOT run](https://github.com/yllaw/medbun/actions/runs/50452529480) and [package experiments](https://github.com/yllaw/medbun/actions/runs/50452717263) are separate observations and do not enter these ratios.
