# Contribute to medbun

The project measures whether unmodified Medplum behaves correctly and uses resources efficiently on Bun. Keep that comparison reproducible. Prefer a small runtime or instrumentation change that can be tested against the same upstream Node baseline.

Useful contributions include quiet Linux benchmark runs, automatic tracing compatibility, broader upstream regression coverage, and tests for streaming, WebSockets and queue retries.

Run the local checks before submitting a pull request.

```sh
node --test metrics.test.mjs
python3 tools/verify-results.py
```

For changes to launch commands or runtime configuration, run the Node and Bun smoke checks in [the run guide](docs/run.md). Do not include generated fixtures, local credentials, logs, patient data or your `artifacts/` directory in a pull request.

Add new benchmark results in a dated directory. Include the exact source revision, runtime and image versions, hardware, resource limits, data size, request count, concurrency, errors, warmup, run order and host contention. Preserve each run and explain any exclusions. Compare equivalent instrumentation and settings. Label sampled working set separately from peak memory and RSS.

Do not overwrite the initial experiment with a new run. The historical data must remain reconstructable even when the runtime or measurement code changes.
