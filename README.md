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

These reviewed measurements use the original Bun 1.5.0 image, before ahead-of-time compilation. They do not measure the AOT build.

On half a CPU, Medbun served **1.58× as many Patient reads per second on AMD64** and **1.52× on ARM64** as the official Node.js image. It used 37% less CPU time per read on AMD64 and 34% less on ARM64. The sampled working set after reads was 45% smaller on AMD64 and 41% smaller on ARM64.

**Explore the interactive charts** · [AMD64](https://medbun.org/?arch=amd64#benchmarks) · [ARM64](https://medbun.org/?arch=arm64#benchmarks)

| Medbun throughput vs Node.js | AMD64 | ARM64 |
| --- | ---: | ---: |
| Patient read | 1.58× | 1.52× |
| Observation search | 1.58× | 1.58× |
| Three-write transaction | 1.22× | 1.26× |
| VM Bot | 1.26× | 1.27× |

<details open>
<summary><strong>AMD64</strong> · Intel Xeon 6975P-C · Linux</summary>

[![AMD64 throughput, server CPU time, sampled memory and p95 latency](benchmarks/2026-12-19/amd64/comparison.svg)](benchmarks/2026-12-19/amd64/results.md)

[AMD64 medians and ranges](benchmarks/2026-12-19/amd64/results.md)

</details>

<details>
<summary><strong>ARM64</strong> · Neoverse-N2 · Linux</summary>

[![ARM64 throughput, server CPU time, sampled memory and p95 latency](benchmarks/2026-12-19/arm64/comparison.svg)](benchmarks/2026-12-19/arm64/results.md)

[ARM64 medians and ranges](benchmarks/2026-12-19/arm64/results.md)

</details>

All **150,000 synthetic requests** passed validation. Each GitHub-hosted VM ran both servers in five alternating pairs with 16 clients, 0.5 CPU and 2 GiB per server, and telemetry off. Compare runtimes within each column. Hardware and host load varied. “Too close” marks overlapping ranges. Memory samples can miss peaks.

[Setup and limitations](benchmarks/2026-12-19/REPORT.md) · [Reproduce the charts](docs/run.md#measure) · [Workflow run](https://github.com/yllaw/medbun/actions/runs/50438442659)

## Run Medplum on Bun

Pull a [tested Linux image](https://github.com/yllaw/medbun/pkgs/container/medbun) for AMD64 or ARM64. Match the Medplum version you already run.

```sh
docker pull ghcr.io/yllaw/medbun:5.3.1-bun1.5.0-aot
```

To build from source, use Docker BuildKit and Bun 1.5.0. The Medplum dependencies stay inside Docker.

```sh
git clone https://github.com/yllaw/medbun.git
cd medbun
bun release.ts build
bun release.ts image
```

- **Already running Medplum?** Follow the [switch and rollback guide](docs/migration.md). The [Compose override](examples/compose.medbun.yaml) uses the tag printed above. Check that your binary storage survives a container replacement first.
- **Starting from scratch?** [Run a local comparison](docs/run.md) with 500 synthetic Patients and 10,000 Observations. The included Compose project uses fixed test credentials and disposable storage.

## What stays upstream

The [Dockerfile](Dockerfile) pins a Medplum source revision, its archive checksum, the matching official image, and Bun. Bun 1.5 compiles the server ahead of time. The AOT image keeps Medplum's production dependencies, native modules, and non-root user and omits the Node executable. The application code, access policies, migrations, and workers come from Medplum.

| What we tested | Result on Medplum 5.3.1 |
| --- | --- |
| Application behavior | Both images passed [nine checks](smoke.ts), including OAuth, project isolation, transaction rollback, Bots, and subscriptions. |
| Sustained traffic | Each image completed 11,849 validated requests in ten minutes with tracing and metrics enabled. |
| Runtime rollback | The official Node.js server read all 525 new Observations written by Bun and executed the stored Bot after PostgreSQL restarted. |

Check [deployment readiness](docs/self-hosting.md) before using live data. The tests leave open questions about external integrations, active-traffic restarts, and long-term capacity. Native `fetch` didn't propagate the test trace header on either runtime.

## Follow upstream releases

Medbun tracks stable Medplum releases until Medplum supports Bun directly. [GitHub Actions](https://github.com/yllaw/medbun/actions/workflows/release.yml) checks hourly and publishes a versioned image after the [compatibility tests](.github/workflows/compatibility.yml) pass on both architectures. You choose when to deploy. There is no floating `latest` tag.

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
