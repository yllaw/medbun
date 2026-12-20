# ![Medbun, the Medplum FHIR server on Bun](docs/assets/medbun.svg)

<p align="center">
  <a href="docs/migration.md"><strong>Migration guide</strong></a> ·
  <a href="https://medbun.org/#agent"><strong>Copy migration prompt</strong></a> ·
  <a href="https://medbun.org/llm.txt"><strong>llm.txt</strong></a>
</p>

<p align="center">
  <a href="https://medbun.org/">medbun.org</a> ·
  <a href="#benchmarks">Benchmarks</a> ·
  <a href="docs/run.md">Run the tests</a> ·
  <a href="docs/self-hosting.md">Production checklist</a>
</p>

Medbun builds and runs the [Medplum](https://github.com/medplum/medplum) FHIR server with [Bun](https://bun.com). If you already self-host Medplum, you can change one server image and keep your web app, SDKs, API endpoints, database, and queues.

Follow the guide or paste the migration prompt into your coding agent. Match your Medplum release and revision, then test the switch and rollback in staging before going live.

## Benchmarks

Bundled ahead-of-time compilation (AOT) is now the default. On half a CPU, Medbun completed **1.54× as many three-write FHIR transactions per second on AMD64** and **1.47× on ARM64** as the official Node.js image. The server used 35% and 32% less CPU time per transaction, respectively.

[Why bundling changed the result](https://medbun.org/aot/) compares Node.js, Bun JIT and bundled AOT, including the workloads where JIT kept up.

**Explore the interactive charts** · [AMD64](https://medbun.org/?arch=amd64#benchmarks) · [ARM64](https://medbun.org/?arch=arm64#benchmarks)

| Medbun throughput vs Node.js | AMD64 | ARM64 |
| --- | ---: | ---: |
| Patient read | 1.56× | 1.47× |
| Observation search | 1.64× | 1.53× |
| Three-write transaction | 1.54× | 1.47× |
| VM Bot | 1.35× | 1.38× |

<details open>
<summary><strong>AMD64</strong> · AMD EPYC 7763 · Linux</summary>

[![AMD64 throughput, server CPU time, sampled memory and p95 latency](benchmarks/2026-12-19-bundled/amd64/comparison.svg)](benchmarks/2026-12-19-bundled/amd64/results.md)

[AMD64 medians and ranges](benchmarks/2026-12-19-bundled/amd64/results.md)

</details>

<details>
<summary><strong>ARM64</strong> · Neoverse-N2 · Linux</summary>

[![ARM64 throughput, server CPU time, sampled memory and p95 latency](benchmarks/2026-12-19-bundled/arm64/comparison.svg)](benchmarks/2026-12-19-bundled/arm64/results.md)

[ARM64 medians and ranges](benchmarks/2026-12-19-bundled/arm64/results.md)

</details>

All **270,000 synthetic requests** passed validation. Each GitHub-hosted VM ran all three runtimes in six different orders with 16 clients, 0.5 CPU and 2 GiB per server, and telemetry off. Compare runtimes within each column. Hardware and host load varied. “Too close” marks overlapping ranges. Memory samples can miss peaks.

[Setup and limitations](benchmarks/2026-12-19-bundled/REPORT.md) · [Reproduce the charts](benchmarks/2026-12-19-bundled/REPORT.md#reproduce-the-charts) · [Workflow run](https://github.com/yllaw/medbun/actions/runs/50457276456)

## Run Medplum on Bun

Choose a [published release](https://github.com/yllaw/medbun/releases) for Linux AMD64 or ARM64. Match the Medplum version and revision you already run. Each tag identifies Medplum, Bun and the Medbun packaging revision. For example, once `r1` is published for this pair, pull it with

```sh
docker pull ghcr.io/yllaw/medbun:5.3.1-bun1.5.0-r1
```

To build from source, use Docker BuildKit and Bun 1.5.0. The Medplum dependencies stay inside Docker.

```sh
git clone https://github.com/yllaw/medbun.git
cd medbun
bun release.ts build
bun release.ts image
```

- **Already running Medplum?** Run `bun medbun.ts doctor` against your staging server after building the image. For a pulled image, pass `--image` with its local reference. The [switch and rollback guide](docs/migration.md#3-check-the-staging-server) covers file-based configuration, storage checks and the Compose override.
- **Want to test rollback locally?** Run `bun rollback.ts` after building and pulling the matching official image. The [rehearsal](docs/run.md#rehearse-rollback) creates a separate synthetic stack and tests Node, Medbun and the original Node image against the same data.
- **Starting from scratch?** [Run a local comparison](docs/run.md) with 500 synthetic Patients and 10,000 Observations. The included Compose project uses fixed test credentials and disposable storage.

## What stays upstream

The [Dockerfile](Dockerfile) pins a Medplum source revision, its archive checksum, the matching official image, and Bun. Bun 1.5 compiles the server and its statically reachable dependencies ahead of time. The AOT image keeps Medplum's production dependencies, native modules, and non-root user and omits the Node executable. The application code, access policies, migrations, and workers come from Medplum.

| Compatibility evidence (includes earlier builds) | Result on Medplum 5.3.1 |
| --- | --- |
| Application behavior | Both images passed [nine checks](smoke.ts), including OAuth, project isolation, transaction rollback, Bots, and subscriptions. |
| Earlier build · sustained traffic | Each image completed 11,849 validated requests in ten minutes with tracing and metrics enabled. |
| Earlier build · runtime rollback | The official Node.js server read all 525 new Observations written by Bun and executed the stored Bot after PostgreSQL restarted. |

Check [deployment readiness](docs/self-hosting.md) before using live data. The tests leave open questions about external integrations, active-traffic restarts, and long-term capacity. Native `fetch` didn't propagate the test trace header on either runtime.

## Follow upstream releases

Medbun tracks stable Medplum releases until Medplum supports Bun directly. [GitHub Actions](https://github.com/yllaw/medbun/actions/workflows/release.yml) checks hourly and publishes a versioned image after the [compatibility and rollback tests](.github/workflows/compatibility.yml) pass on both architectures. Each GitHub release records the image digest, resolved Dockerfile and [packaging changes](CHANGELOG.md). You choose when to deploy. There is no floating `latest` tag.

Each publication starts a [separate benchmark](.github/workflows/benchmarks.yml). We [review the measurements](docs/run.md#review-a-release-benchmark) before updating the chart. To try a newer release from source, resolve the pins locally.

```sh
bun release.ts sync
git diff -- Dockerfile
bun release.ts build
```

Use `bun release.ts sync --version X.Y.Z` to target your Medplum version. Review the new pins and [run compatibility checks](docs/run.md) before switching.

**Star Medbun** to find it again when you upgrade Medplum. [Share your benchmark](CONTRIBUTING.md) to help other self-hosters compare hardware and workloads.

## License

[Apache-2.0](LICENSE) · [Project notice](NOTICE) · [Medplum notice](third-party/medplum-NOTICE.txt) · [Original October 2026 experiment](benchmarks/2026-10-28/REPORT.md)

Medbun is independent of Medplum. Medplum, Bun, and the image dependencies retain their respective licenses.
