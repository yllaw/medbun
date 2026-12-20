# Contribute to medbun

Keep the difference from Medplum limited to building and running the server with Bun. Send application changes upstream. Keep the upstream source, deployment contract, and dependencies intact. Compare the result with the matching official Node image.

Use `bun release.ts sync` to prepare a maintenance update. Inspect the Dockerfile diff, the upstream server build script, and the official image entry point. Review changes to upstream release notes, migrations, and licenses. Keep Bun upgrades separate from upstream updates when possible.

Useful contributions include quiet Linux benchmark runs, automatic tracing compatibility, broader upstream regression coverage, and tests for streaming, WebSocket reconnection, object storage and worker restarts during retries.

To ship a packaging change independently, increment the positive integer `MEDBUN_REVISION` in the Dockerfile and add a [changelog entry](CHANGELOG.md). This revision applies across supported Medplum versions. Release discovery works through missing tags one per run. Never reuse a published revision for different packaging. Check the tag with `bun release.ts image` and run the [rollback rehearsal](docs/run.md#rehearse-rollback) before submitting the change.

Use Bun 1.5.0 and Docker Compose v2. The TypeScript checks, tests, and site builder run on Bun. The browser receives JavaScript compiled from TypeScript. The reference server uses the official Medplum image for comparison and rollback testing.

Run the local checks before submitting a pull request.

```sh
bun install --frozen-lockfile --ignore-scripts
bun check
bun lint
bun test --aot
for host in benchmarks/2026-12-19-release/*64; do
  bun tools/benchmark-data.ts --check "$host"
done
for host in benchmarks/2026-12-18/paired benchmarks/2026-12-19/*64 benchmarks/2026-12-20-r1/*64; do
  bun tools/benchmark-data.ts --check "$host"
  bun tools/benchmark-charts.ts --check "$host"
done
bun tools/verify-results.ts
bun tools/bundled-results.ts --check
```

The test suite includes [generated properties](docs/run.md#run-generated-tests). Run [the differential comparison](docs/run.md#compare-generated-requests-with-nodejs) to replay the same synthetic FHIR requests on Node.js and Medbun. Keep the failing seed with any regression report.

For changes to release pins, build steps, or runtime configuration, run the native, smoke, and telemetry checks in [the run guide](docs/run.md). Record the results against the exact source revision. Review [production criteria](docs/self-hosting.md) before recommending a deployment. Do not include generated fixtures, local credentials, logs, patient data, or your `artifacts/` directory in a pull request.

Add new benchmark results in a dated directory. Include the exact source revision, runtime and image versions, hardware, resource limits, data size, request count, concurrency, errors, warmup, run order and host contention. Preserve each run and explain any exclusions. Compare equivalent instrumentation and settings. Label sampled working set separately from peak memory and RSS.

Do not overwrite the initial experiment with a new run. The historical data must remain reconstructable even when the runtime or measurement code changes.

## Preview the website

Build the [GitHub Pages site](https://medbun.org/) into an empty directory. Serve only the generated files.

```sh
bun tools/preview.ts
```

Open [the local preview](http://127.0.0.1:8000/). Switch between AMD64 and ARM64 with a metric selected and reload the page to check the shared link.

When promoting [reviewed benchmarks](docs/run.md#review-a-release-benchmark), use the two exports from the same cloud run and verify their host labels and image digest. Update the release directory in `build_site.ts`, the chart checks in the Website workflow, the website copy, tests and README together. The [AOT article](https://medbun.org/aot/) uses its own three-runtime experiment. Keep those inputs separate. GitHub Pages deploys the generated site after the change lands on `main`.
