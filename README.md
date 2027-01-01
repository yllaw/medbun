# ![Medbun, the Medplum FHIR server on Bun](docs/assets/medbun.svg)

<p align="center">
  <a href="https://medbun.org/docs/"><strong>Migration docs</strong></a> ·
  <a href="https://medbun.org/#agent"><strong>Copy migration prompt</strong></a> ·
  <a href="https://medbun.org/llm.txt"><strong>llm.txt</strong></a>
</p>

<p align="center">
  <a href="https://medbun.org/">medbun.org</a> ·
  <a href="#benchmarks">Benchmarks</a> ·
  <a href="docs/run.md">Run the tests</a> ·
  <a href="docs/self-hosting.md">Production checklist</a>
</p>

Medbun runs the [Medplum](https://github.com/medplum/medplum) FHIR backend on [Bun](https://bun.com). **Only the server image changes.** Keep your web app, [`@medplum/react` components](https://github.com/medplum/medplum/tree/main/packages/react), SDKs, API endpoints, database and queues.

Follow the guide or paste the migration prompt into your coding agent. Match your Medplum release and revision, then test the switch and rollback in staging before going live.

## Benchmarks

**Up to 1.79× the throughput and up to 86% less sampled server memory** than the official Node.js image on half a CPU.

The [published r1 image](https://github.com/yllaw/medbun/releases/tag/5.3.1-bun1.5.0-r1) served 354.8 Observation searches per second on AMD64 versus 198.0 on Node.js. The largest memory difference came after AMD64 transactions, where the median working set was 94.8 MiB versus 655.2 MiB.

**Explore the interactive charts** · [AMD64](https://medbun.org/?arch=amd64#benchmarks) · [ARM64](https://medbun.org/?arch=arm64#benchmarks)

| Medbun throughput vs Node.js | AMD64 | ARM64 |
| --- | ---: | ---: |
| Patient read | 1.70× | 1.51× |
| Observation search | 1.79× | 1.66× |
| Three-write transaction | 1.60× | 1.47× |
| VM Bot | 1.51× | 1.40× |

<details open>
<summary><strong>AMD64</strong> · Intel Xeon 6975P-C · Linux</summary>

[![AMD64 throughput, server CPU time, sampled memory and p95 latency](benchmarks/2026-12-20-r1/amd64/comparison.svg)](benchmarks/2026-12-20-r1/amd64/results.md)

[AMD64 medians and ranges](benchmarks/2026-12-20-r1/amd64/results.md)

</details>

<details>
<summary><strong>ARM64</strong> · Neoverse-N2 · Linux</summary>

[![ARM64 throughput, server CPU time, sampled memory and p95 latency](benchmarks/2026-12-20-r1/arm64/comparison.svg)](benchmarks/2026-12-20-r1/arm64/results.md)

[ARM64 medians and ranges](benchmarks/2026-12-20-r1/arm64/results.md)

</details>

All **150,000 synthetic requests** passed validation. Each GitHub-hosted VM ran five pairs of trials, alternating which runtime started first. We used 16 clients, 0.5 CPU and 2 GiB per server, with telemetry off. Ratios compare medians within each column. “Too close” marks overlapping ranges. Memory samples can miss peaks.

[Setup and limitations](benchmarks/2026-12-20-r1/REPORT.md) · [Reproduce the charts](benchmarks/2026-12-20-r1/REPORT.md#reproduce-the-charts) · [Workflow run](https://github.com/yllaw/medbun/actions/runs/50561945559)

The [previous release run](benchmarks/2026-12-19-release/REPORT.md) used a different AMD64 processor. Compare Medbun with Node.js on the same host. The [earlier AOT study](https://medbun.org/aot/) compares Node.js, Bun JIT and bundled ahead-of-time compilation in a separate experiment.

## Run Medplum on Bun

Choose a [published release](https://github.com/yllaw/medbun/releases) for Linux AMD64 or ARM64. Match the Medplum version and revision you already run. The benchmark image below can stall on Brotli downloads. For Brotli support, choose a release with the [r2 fix](docs/resilience.md#check-binary-transfer-encoding) or build from source.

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

- **Already running Medplum?** Use the [five-minute quickstart](docs/migration.md) for a published image. It covers custom Compose projects, Binary storage, and rollback. For a local source build, use [the container checks](docs/cli.md#inspect-a-local-build).
- **Running two or more workers?** [Switch a live deployment](docs/live-switch.md) behind a load balancer without stopping traffic.
- **Want to test rollback locally?** Run `bun rollback.ts` after building and pulling the matching official image. The [rehearsal](docs/run.md#rehearse-rollback) creates a separate synthetic stack and tests Node, Medbun and the original Node image against the same data.
- **Starting from scratch?** [Run a local comparison](docs/run.md) with 500 synthetic Patients and 10,000 Observations. The included Compose project uses fixed test credentials and disposable storage.

### Install the Medbun CLI

From the checkout with the pins you plan to run, use Bun 1.5.0 to build a standalone executable. Run these commands in a shell that stops on failure.

```sh
bun install-cli.ts "$HOME/.local/bin"
export PATH="$HOME/.local/bin:$PATH"
medbun --version
MEDBUN_IMAGE=$(medbun release) && docker pull "$MEDBUN_IMAGE" && medbun verify --image "$MEDBUN_IMAGE"
```

In your existing staging Compose directory, run the read-only checks.

```sh
medbun doctor
medbun switch --dry-run
```

[Protect Binary files](docs/migration.md#protect-binary-files) and drain traffic and jobs before switching. Use the same CLI build for rollback.

```sh
medbun switch --yes
medbun verify
medbun status
```

Drain again and run `medbun rollback --yes` to restore the original Node image. For an isolated write test, run `medbun verify --synthetic --disposable`. See the [CLI reference](docs/cli.md) for flags and JSON output.

## What stays upstream

The [Dockerfile](Dockerfile) pins a Medplum source revision, its archive checksum, the matching official image, and Bun. Bun 1.5 compiles the server and its statically reachable dependencies ahead of time. The AOT image keeps Medplum's production dependencies, native modules, and non-root user and omits the Node executable. The application code, access policies, migrations, and workers come from Medplum.

[Run the generated tests](docs/run.md#run-generated-tests) to check the test validators and compare Medbun with the official Node.js server on identical synthetic FHIR scenarios.

| Compatibility evidence (includes earlier builds) | Result on Medplum 5.3.1 |
| --- | --- |
| Application behavior · Linux ARM64 | Both images passed [12 smoke checks](docs/run.md#check-each-runtime), including OAuth, project isolation, transaction rollback, WebSocket notifications, binary storage and a failed Bot delivery followed by a successful retry. |
| Earlier build · sustained traffic | Each image completed 11,849 validated requests in ten minutes with tracing and metrics enabled. |
| Earlier build · runtime rollback | The official Node.js server read all 525 new Observations written by Bun and executed the stored Bot after PostgreSQL restarted. |

Check [deployment readiness](docs/self-hosting.md) before using live data. The tests leave open questions about external integrations, crashes during Bot execution, and long-term capacity. Native `fetch` didn't propagate the test trace header on either runtime.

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
