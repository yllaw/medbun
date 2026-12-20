# Switch a self-hosted Medplum server to Medbun

Use this guide to try Bun on a **staging copy** of an existing Medplum deployment. You replace one server container. The web app, SDKs, API URLs, PostgreSQL, Redis or Valkey, and binary store stay in place. No FHIR export or import is required for a same-release switch.

These steps assume Docker Compose, a single `medplum-server` service, and a short maintenance window. Use synthetic records. If you use another orchestrator, follow the [image requirements](#other-deployment-tools) and the same verification steps.

To work with a coding agent, [preview and copy the migration prompt](https://medbun.org/#agent) or open [llm.txt](https://medbun.org/llm.txt). Keep secrets and patient data out of the conversation. Review the proposed service change and rollback commands before allowing the agent to act.

## 1. Protect your data and rollback image

**Stop if binary files live only in the server container.** The [upstream full-stack example](https://github.com/medplum/medplum/blob/87a80a0c8fdbbb35d6d8c080f522f382e610203a/docker-compose.full-stack.yml) sets `MEDPLUM_BINARY_STORAGE=file:./binary/` without mounting that directory. Replacing the container can delete uploaded files and Bot code.

- Copy existing files to persistent storage before recreating anything. Mounting an empty directory over existing files hides them. Verify that the server user, UID 1000, can read and write there.
- Test a coordinated restore of PostgreSQL and binary storage. Keep the same storage signing keys. Confirm that a stored file downloads after a restart.
- Isolate the staging database, queue, storage, and outbound integrations from production. Record a known synthetic resource ID and a file to check on both runtimes.

Use your existing staging Compose project throughout. Keep any project name, environment file, profiles, and additional `-f` arguments you normally use. Run the commands in one shell from your staging stack directory. Adjust the file name and URL first.

```sh
STACK=docker-compose.full-stack.yml
BASE_URL=http://localhost:8103
docker compose -f "$STACK" ps medplum-server
curl -fsS "$BASE_URL/healthcheck"
```

Confirm one running server. Record the full `version`, including the Git revision. Require `ok`, `postgres`, and `redis` to be true.

Find the immutable reference for the running official image.

```sh
SERVER_ID=$(docker compose -f "$STACK" ps -q medplum-server)
IMAGE_ID=$(docker inspect --format '{{.Image}}' "$SERVER_ID")
docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$IMAGE_ID"
```

In your staging file, pin the server's `image:` to the printed `medplum/medplum-server@sha256:…` reference. Save the original deployment settings. Keep the image locally for rollback. If you cannot identify or restore this exact image, stop here.

## 2. Match the Medplum release

Install Git, Bun 1.5.0, and Docker with BuildKit and Compose v2 or later. Clone Medbun beside your staging stack, or set `MEDBUN_DIR` to an existing checkout.

```sh
git clone https://github.com/yllaw/medbun.git ../medbun
MEDBUN_DIR=$(cd ../medbun && pwd)
OVERRIDE="$MEDBUN_DIR/examples/compose.medbun.yaml"
grep '^ARG [A-Z0-9_]*=' "$MEDBUN_DIR/Dockerfile"
```

Compare `MEDPLUM_IMAGE` and `MEDPLUM_COMMIT` with the official image digest and the health check revision. **Keep the Medplum release and revision identical.** If your deployment uses another stable release, run `bun "$MEDBUN_DIR/release.ts" sync --version X.Y.Z` with that version. Review the new pins and [test that release separately](run.md). Stop if the pins still differ. Schedule any Medplum upgrade separately.

For a [published release](https://github.com/yllaw/medbun/releases), use its Medbun Git tag and resolved Dockerfile. Confirm the image tag exists before pulling it on your staging engine. Record the digest for repeat deployments.

```sh
export MEDBUN_IMAGE="ghcr.io/yllaw/$(bun "$MEDBUN_DIR/release.ts" image)"
docker pull "$MEDBUN_IMAGE"
```

You can also build from the verified pins on the staging engine.

```sh
bun "$MEDBUN_DIR/release.ts" build
MEDBUN_IMAGE=$(bun "$MEDBUN_DIR/release.ts" image)
export MEDBUN_IMAGE
```

The build prints the Medplum version, revision, and Bun version. Compare them with the expected pins. Build on the Docker engine that runs your staging stack.

## 3. Check the staging server

While Node is running, use the container ID and base URL from step 1. For a server configured with `env`, run

```sh
bun "$MEDBUN_DIR/medbun.ts" doctor --container "$SERVER_ID" --url "$BASE_URL" --image "$MEDBUN_IMAGE"
```

For a `file:` argument, append `--config /local/path/to/server.json`. Supply the same JSON file mounted in the server. Doctor reads its binary storage setting locally. Confirm that the file matches the running configuration. Mixed configuration sources and custom entry points require separate review.

Doctor reads Docker metadata and requests `/healthcheck`. It checks dependency health, the Medplum version and commit, the local rollback digest, the candidate labels, the Linux architecture and the binary storage mount. It never pulls images, changes services or writes test data. For external storage, verify access and persistence yourself. A writable mount alone cannot prove file access as UID 1000.

Without flags, doctor looks for one running Compose `medplum-server` and uses `http://localhost:8103`. The candidate defaults to `MEDBUN_IMAGE` or the local build tag. Confirm that the URL reaches that container. Add `--json` for a report with `passed` and `checks`. Exit code 0 allows a staging rehearsal with the listed manual checks. Resolve blockers on exit 1. Exit 2 indicates invalid arguments.

### Preview the switch

The [Compose override](../examples/compose.medbun.yaml) changes the server image and disables registry pulls for it. If your service has another name, copy the override, change the service key, and use that name in every command.

Keep the [configuration argument](https://www.medplum.com/docs/self-hosting/setting-configuration), such as `env` or `file:/path/to/config.json`. The image supplies its own entry point. Resolve any custom Node entry point, Node flags, or command that starts Node before continuing. Keep the original settings for rollback.

```sh
docker compose -f "$STACK" -f "$OVERRIDE" config --quiet
docker compose -f "$STACK" -f "$OVERRIDE" config --images medplum-server
```

Confirm the output includes the exact local Medbun tag. Dependencies may also appear. Keep the [override last](https://docs.docker.com/compose/how-tos/multiple-compose-files/merge/). Avoid sharing expanded configuration because it can contain credentials.

## 4. Switch the server and verify it

Drain incoming traffic and wait for active requests and jobs to finish. Leave PostgreSQL, Redis, and storage running. Use a shutdown timeout longer than your server's configured shutdown period.

```sh
docker compose -f "$STACK" stop -t 60 medplum-server
docker compose -f "$STACK" -f "$OVERRIDE" up -d --no-deps --no-build --pull never medplum-server
```

After startup, check the executable, Bun version, and service health.

```sh
SERVER_ID=$(docker compose -f "$STACK" -f "$OVERRIDE" ps -q medplum-server)
docker inspect --format '{{.Path}} {{.Config.Image}}' "$SERVER_ID"
docker exec "$SERVER_ID" bun --version
curl -fsS "$BASE_URL/healthcheck"
```

Expect `bun` and the built tag. The health response must show the original Medplum version and healthy dependencies. The `runtime` field can report a Node compatibility version on Bun. Check any configured readers and extra Redis instances too.

1. Sign in through your normal app. Read the saved record and download the same file.
2. Write a synthetic resource and record its ID. Read it back and verify the contents.
3. Trigger a test subscription or Bot. Check that it finishes once and that the queue drains.
4. Check error rates, latency, logs, and [traces and metrics](self-hosting.md#traces-and-metrics). Test any WebSocket or streaming clients you use.

If any check fails, keep traffic drained and roll back. If you keep Medbun in staging, include the override and image variable in every subsequent Compose update.

## 5. Roll back to the official server

Rehearse rollback even after a successful switch. Drain traffic and jobs again. Restore any original entry point or command and use the pinned staging file **without** the Medbun override.

```sh
docker compose -f "$STACK" stop -t 60 medplum-server
docker compose -f "$STACK" up -d --no-deps --no-build --pull never medplum-server
SERVER_ID=$(docker compose -f "$STACK" ps -q medplum-server)
docker inspect --format '{{.Path}} {{.Image}}' "$SERVER_ID"
```

Expect `node` and the original `IMAGE_ID`. After startup, repeat the health and application checks. Read the resource created on Bun, download the file, and check for missing or repeated jobs before restoring traffic. Replacing a server image cannot undo database migrations.

## Other deployment tools

Push the built image to your own registry. Pin its digest in your staging deployment and let the image supply its entry point. Keep the existing configuration arguments, storage mounts, service discovery, secrets, and health probes. Save the original deployment revision for rollback. Use your orchestrator's rollout and rollback controls, then perform the checks above.

Review the [production criteria](self-hosting.md#production-criteria) before any live rollout. Medbun's own `compose.yaml`, `prototype.ts`, and benchmark scripts are for disposable fixtures. They can replace a test database and clear Redis. Keep them away from your deployment.
