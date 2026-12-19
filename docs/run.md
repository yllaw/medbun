# Test the two server images

Use Docker with BuildKit, Compose v2 or later, and Python 3.10 or later. The benchmark controller requires a local Unix Docker socket, as provided by Docker Desktop on macOS and a local Linux Docker engine. Windows and remote Docker contexts are not supported by the resource collector.

The recorded comparison used Linux ARM64 containers. Other architectures have not been benchmarked. Allow at least 4 GiB of available Docker memory for this project, plus memory for your other services.

## Build and seed

Use a disposable Docker environment and a fresh checkout for each release. The experiment reuses fixed container names, a database volume, and local files. Starting a new version can migrate an existing database. Never point these commands at a deployment. Run them from the repository root.

```sh
python3 release.py build
python3 prototype.py native
docker compose up -d --wait postgres redis
python3 prototype.py start bun 2
python3 prototype.py seed
```

The build checks Bun's version and matches the Medplum version and Git revision against the source pins. The native probe checks bcrypt on both images. Initial startup runs Medplum's schema migrations and definition seed. Allow several minutes. The seed command then creates 500 synthetic Patients, 10,000 Observations, and a trusted VM Bot. It prints `seedComplete`, stops the server, and snapshots the database. Repeating a completed seed command leaves the snapshot unchanged.

This project uses its own `medbun` container names, internal Docker network and database volume. It publishes no ports. The configuration contains fixed synthetic credentials and is intended only for this experiment. Do not connect it to a real database or use patient data.

## Check each runtime

The smoke checks write data. Start with a fresh snapshot. To repeat a run, restore it first. `restore` drops and recreates the synthetic database and clears the dedicated Redis instance. It discards changes made after the snapshot. Snapshot and restore use PostgreSQL 16's [`FILE_COPY` strategy](https://www.postgresql.org/docs/16/sql-createdatabase.html) with the server stopped. These test snapshots do not include binary storage.

```sh
python3 prototype.py start bun 2
python3 prototype.py smoke bun
python3 prototype.py restore
python3 prototype.py start node 2
python3 prototype.py smoke node
```

Each smoke run must print nine passing checks. The `2` gives startup and compatibility checks two CPUs. Measured experiments always start the server with the fixed 0.5 CPU limit.

Both images use their default entry points. The controller checks the executable, release, database, and Redis. Bun reports a Node compatibility version in `/healthcheck`. Use the native probe to identify the Bun version.

## Measure

The following commands restore the synthetic snapshot repeatedly. Run one experiment at a time. Two controllers would share the same database and container names. Use a quiet machine and record competing work before interpreting performance.

```sh
python3 experiment.py pilot
python3 experiment.py profile
python3 experiment.py measure
python3 summarize.py
```

`measure` runs five counterbalanced pairs. It restores the database before each trial and writes fresh results under the ignored `artifacts/` directory. The profiler and pilot results are excluded from the measured summary. The published sample remains under `benchmarks/2026-10-28/`.

You can reconstruct the published table without Docker.

```sh
python3 summarize.py benchmarks/2026-10-28
```

This command rewrites that directory's `summary.json` from its per-run resource files. The following command checks the published result without changing files.

```sh
python3 tools/verify-results.py
```

## Check telemetry separately

The first command restores the synthetic snapshot for each runtime.

```sh
python3 telemetry.py
python3 telemetry-canary.py
```

The receiver stays on the internal Docker network and forwards nothing. The first command checks automatic instrumentation. The second checks a manually created span. Read `artifacts/node-telemetry.json`, `artifacts/bun-telemetry.json` and the two canary files. Successful API requests alone do not establish tracing parity.

## Stop

```sh
python3 prototype.py stop
```

The command stops this project's containers and retains its database volume, generated binary files and evidence. A later session starts with `docker compose up -d --wait postgres redis`.
