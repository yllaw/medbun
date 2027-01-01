# Switch Medplum to Bun

Try Medbun on a single Docker Compose server and return to the exact official Node.js image. Keep the same Medplum release, database, Redis, Binary store, web app, and ports. To replace two or more workers behind a load balancer while they serve traffic, [switch a live deployment](live-switch.md).

## Five-minute quickstart

Start in the directory of a running **local or staging** Compose project with synthetic data. Use Linux AMD64 or ARM64 containers, a recent Docker Compose with `config --hash`, Git, and Bun 1.5.0.

Build the standalone CLI in a separate checkout. If you already have Medbun, run the installer there instead.

```sh
git clone https://github.com/yllaw/medbun.git ../medbun
(cd ../medbun && bun install-cli.ts "$HOME/.local/bin")
export PATH="$HOME/.local/bin:$PATH"
medbun --version
```

Check the [published release](https://github.com/yllaw/medbun/releases) against your Medplum version. Fetch the immutable image and run the read-only checks.

```sh
image=$(medbun release) && docker pull "$image"
medbun doctor
medbun switch --dry-run
```

Expect the original Node version, the full Git revision, and healthy dependencies. Resolve every **BLOCKED** result. Review each **WARNING** before continuing. A different Medplum version requires [a matching CLI build](cli.md#install-for-another-release) and published digest. Plan any Medplum upgrade separately.

## Protect Binary files

> **Stop if uploads or Bot code live only in the server container.** Mounting an empty directory over the files hides them. Recreating the container can delete them.

1. Check `MEDPLUM_BINARY_STORAGE` or the mounted JSON file's `binaryStorage`. For `file:./binary/`, the image resolves the directory to `/usr/src/medplum/binary`.
2. Drain writes. Copy any container-local files to a durable directory before replacement. Verify the copy, ownership, and access for UID 1000. Keep the same storage signing keys.
3. Use a named volume or bind mount at the configured path. Test a coordinated restore of PostgreSQL and the Binary store. Check a known synthetic download and deployed Bot.
4. For external storage, verify persistence and permissions separately. Doctor recognizes the configuration but cannot prove the bucket is reachable.

Doctor checks directory access without opening uploaded files. For a server with a `file:` argument, bind mount the JSON file or its parent directory. The CLI checks the local file against its mounted contents. Keep secrets, raw Docker output, and patient data out of chat and logs.

## Switch and verify

Keep traffic drained. Let active jobs finish. Preserve the original Compose files, environment, and local official image. Add `.medbun/` to the stack's Git ignore rules.

```sh
medbun switch --yes
medbun status
medbun verify
```

Expect Bun, the same Medplum revision, healthy PostgreSQL and Redis, a FHIR CapabilityStatement, and zero unexpected restarts. The CLI replaces only the server. It leaves your original files intact and writes the selected digest and probe to the printed Compose override.

For later sessions, include that override last in your normal Compose command. For a project named `staging` with a single base file, use

```sh
docker compose -p staging -f compose.yaml \
  -f .medbun/staging/medplum-server/compose.json up -d --no-deps medplum-server
```

Plain `docker compose up` without the override can restore the base image. Give Medbun only the original Compose files. Keep the private `state.json` beside the override for recovery.

## Roll back to Node

Drain traffic and jobs again. Use the same directory and options as the switch. Rollback also works after a failed start or an interrupted replacement.

```sh
medbun rollback --dry-run
medbun rollback --yes
medbun status
medbun verify
```

Confirm the original Node image digest and health. Read the synthetic resources and files created on Bun, then execute the Bot. Keep traffic drained if anything fails. Rollback changes the runtime. It cannot undo database migrations or restore deleted files.

## Custom Compose projects

Repeat `-f` in merge order. Use `--port` for the HTTP port **inside** the container. A host mapping such as `18103:8103` needs no flag. The CLI runs probes inside the selected server.

```sh
staging_medbun() {
  medbun "$@" -p demo -f stack.yml -f staging.yml \
    --env-file .env.staging --service api --port 9103
}
staging_medbun doctor --json
staging_medbun switch --dry-run
```

After review and a traffic drain, run `staging_medbun switch --yes`. Use `staging_medbun verify` and `staging_medbun rollback --yes` for that same project.

## Disposable rehearsal

For local development, these flags create a separate Compose project with a fresh database, an internal network, and synthetic fixtures. The command removes that project and its volumes when it finishes. It rejects existing-stack options.

```sh
medbun verify --synthetic --disposable
```

The rehearsal authenticates, creates FHIR resources, tests search, update and validation, compares Binary bytes, executes a Bot, and checks Subscription delivery. It restarts Bun and checks the saved data again on Node. It also verifies that PostgreSQL, Redis, and the app keep their original containers.

For **staging**, rehearse the switch and rollback on an isolated copy of your configuration. Verify sign-in, storage, queues, Bots, WebSockets, monitoring, and integrations. For **production**, review the [production criteria](self-hosting.md#production-criteria) and test recovery against your own requirements. The disposable rehearsal alone cannot qualify a live rollout.

## Manual override

For a manual rehearsal, use the [drop-in Compose override](../examples/compose.medbun.yaml). It assumes `medplum-server` and internal port 8103. Adjust both for your stack. Keep the image entry point and a single `env` or `file:` argument. Pin the original image by digest in the base file before proceeding.

```sh
export MEDBUN_IMAGE="$(medbun release)"
docker pull "$MEDBUN_IMAGE"
docker compose -f compose.yaml -f ../medbun/examples/compose.medbun.yaml config --quiet
```

After a traffic drain, run `docker compose -f compose.yaml -f ../medbun/examples/compose.medbun.yaml up -d --no-deps --no-build --pull never medplum-server`. To return to Node, drain again and run the command with just the pinned base file. Manual changes do not create a CLI rollback record.

## Troubleshooting

- **No matching release.** Compare `medbun --version` with the GitHub release and its Dockerfile pins. Keep the official server if no exact match exists.
- **Wrong service or configuration.** Check `docker compose ps`, the project name, file order, environment files, and profiles. Restore the original settings if the running service hash differs. Never share expanded configuration.
- **Health check fails.** Check the internal HTTP port, `/healthcheck`, `/fhir/R4/metadata`, PostgreSQL, and Redis. Remove custom Node entry points and flags. Medbun supplies a direct Bun probe and restores the original check on rollback.
- **Interrupted switch.** Run `medbun status --json` and keep the rollback record. If the new server cannot start, run `medbun rollback --yes`. If Compose left two server containers, the CLI refuses to choose one. Keep traffic drained and inspect both images and mounts before resolving the duplicate. Stop on a revision or storage mismatch. Never use `down --volumes` on your stack.

For automation, see the [CLI reference](cli.md) and [migration prompt for coding agents](https://medbun.org/llm.txt). Keep production unchanged during the rehearsal.
