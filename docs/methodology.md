# Measurement design for the October 2026 comparison

These notes describe the [original results](../benchmarks/2026-10-28/REPORT.md). The current build compiles the server with Bun and compares it with the official Node image. New runs measure both compiler and runtime differences. Follow the [run guide](run.md) for current commands.

Question: Does Medplum 5.2.9 run correctly on Bun 1.4.4, and does the change reduce server work or improve complete HTTP request throughput/latency relative to its shipped Node 24.22.1 runtime?

The claim this experiment can support is limited to synthetic FHIR API calls and a small local VM Bot in one Linux ARM64 Docker environment. It cannot establish application user-visible latency or production capacity/cost savings.

## Frozen comparison

- Same upstream release, compiled application, npm dependencies, OS, production NODE_ENV, configuration, fixture snapshot, Docker network and hardware.
- Server: 0.5 CPU, 2 GiB. Postgres: 2 CPU, 1 GiB. Redis: 0.5 CPU, 256 MiB. Node load generator: 1 CPU, 512 MiB; same client for both.
- 500 synthetic Patients, 10,000 Observations (20 each), ordinary project-scoped client, strict mode, transaction-bundles enabled. Custom example.test codes, no real medical data.
- 16 concurrent closed-loop requests, keep-alive via the same Node fetch implementation. Each workload validates HTTP status and actual payload contents. Transaction success requires all three entries to succeed.
- Restore the seeded database and flush only the dedicated Redis before each runtime trial. Reads/searches run before measured writes. Fixed request counts give equal work and fixture growth.
- Per-workload warmup: 2,000 Patient reads; 500 searches; 200 three-write transactions; 200 VM Bot calls. Measured: 5,000 reads; 1,500 searches; 500 transactions; 500 Bot calls.
- Five paired trials, order counterbalanced Node/Bun then Bun/Node, repeated. Report medians, ranges, all failures, latency percentiles, client/server/database CPU, memory, and host load.
- Both candidates load Medplum's OpenTelemetry initializer, but no export endpoint is configured, so instrumentation is disabled by its upstream configuration check. Node retains the upstream ESM loader. Bun uses --preload because it does not implement equivalent Node loader hooks. Telemetry parity is a separate qualification item.
- Default background workers, audit behavior, binary storage and cryptography remain enabled. Binary storage is a local synthetic directory. Outbound network is blocked by the internal Docker network; no cloud services or credentials are used.

## Diagnostics and limitations

Pilot and CPU-profile runs are excluded from headline measurements. Docker Engine resource counters and pg_stat_statements are sampled around each measured workload. Host contention is recorded. Load-generator CPU saturation, errors, a missing fixture feature, or unequal work invalidate a comparison.

The pilot found the 0.5 CPU server quota saturated while PostgreSQL and the load generator retained headroom. Cold seed/migration time is excluded. FHIR startup/health checks are separate from request timing. This is a capacity-oriented closed-loop test; p95 is not a production SLA prediction and does not correct coordinated omission.

Production qualification still requires the actual deployment architecture, cloud storage/integration paths, full upstream regression suite, concurrency/auth review, telemetry parity, upgrades and a sustained soak. No live infrastructure was inspected or changed.
