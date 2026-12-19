# Contribute to medbun

Keep the difference from Medplum limited to building and running the server with Bun. Send application changes upstream. Keep the upstream source, deployment contract, and dependencies intact. Compare the result with the matching official Node image.

Use `python3 release.py sync` to prepare a maintenance update. Inspect the Dockerfile diff, the upstream server build script, and the official image entry point. Review changes to upstream release notes, migrations, and licenses. Keep Bun upgrades separate from upstream updates when possible.

Useful contributions include quiet Linux benchmark runs, automatic tracing compatibility, broader upstream regression coverage, and tests for streaming, WebSockets and queue retries.

Run the local checks before submitting a pull request.

```sh
node --test metrics.test.mjs soak.test.mjs
python3 -m unittest -v test_release test_upstream test_telemetry test_benchmark_data test_build_site
for host in benchmarks/2026-12-18/paired benchmarks/2026-12-19/amd64 benchmarks/2026-12-19/arm64; do
  python3 tools/benchmark-data.py --check "$host"
  python3 tools/benchmark-charts.py --check "$host"
done
python3 tools/verify-results.py
```

With Docker Compose installed, run `python3 -m unittest -v test_migration` to verify the staging override. For changes to release pins, build steps, or runtime configuration, run the native, smoke, and telemetry checks in [the run guide](docs/run.md). Record the results against the exact source revision. Review [production criteria](docs/self-hosting.md) before recommending a deployment. Do not include generated fixtures, local credentials, logs, patient data, or your `artifacts/` directory in a pull request.

Add new benchmark results in a dated directory. Include the exact source revision, runtime and image versions, hardware, resource limits, data size, request count, concurrency, errors, warmup, run order and host contention. Preserve each run and explain any exclusions. Compare equivalent instrumentation and settings. Label sampled working set separately from peak memory and RSS.

Do not overwrite the initial experiment with a new run. The historical data must remain reconstructable even when the runtime or measurement code changes.

## Preview the website

Build the [GitHub Pages site](https://medbun.org/) into an empty directory. Serve only the generated files.

```sh
output=$(mktemp -d)
python3 build_site.py "$output"
python3 -m http.server 8000 --bind 127.0.0.1 --directory "$output"
```

Open [the local preview](http://127.0.0.1:8000/). Switch between AMD64 and ARM64 with a metric selected and reload the page to check the shared link.

When promoting [reviewed benchmarks](docs/run.md#review-a-release-benchmark), use the two exports from the same cloud run and verify their host labels and image digest. Update the comparison directory in `build_site.py`, the chart checks in both workflows, the website copy, tests and README together. GitHub Pages deploys the generated site after the change lands on `main`.
