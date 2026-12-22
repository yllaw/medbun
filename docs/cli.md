# Medbun CLI reference

[Install the CLI and rehearse a migration](migration.md). The standalone executable embeds the Dockerfile pins in the checkout used to build it. Rebuild with `bun install-cli.ts "$HOME/.local/bin"` when those pins change. Keep your previous executable until rollback is complete. To uninstall, remove the executable.

## Install for another release

The release workflow can resolve different Medplum pins from those on the default branch. Find the exact version on the [releases page](https://github.com/yllaw/medbun/releases). In a **fresh CLI checkout**, replace the checkout's Dockerfile with the Dockerfile attached to that release. Keep the current CLI sources. Older tags can predate the migration commands.

For example, with GitHub CLI and the Bun version from the chosen tag, run the following in an empty parent directory. Replace the tag with your match. Stop on failure.

```sh
set -e
tag=5.3.1-bun1.5.0-r2
git clone https://github.com/yllaw/medbun.git "medbun-$tag"
cd "medbun-$tag"
gh release download "$tag" --repo yllaw/medbun --pattern Dockerfile --clobber
bun install-cli.ts "$HOME/.local/bin"
"$HOME/.local/bin/medbun" --version
"$HOME/.local/bin/medbun" release
```

Check that the printed tag matches your choice. Do not mix an older Dockerfile with a newer release digest. Keep your staging project on the original runtime if the lookup fails.

## Commands

| Command | Effect |
| --- | --- |
| `medbun --version` | Print the packaged Medplum, Bun, and Medbun revision tag. |
| `medbun release` | Read the stable GitHub release for that tag. Print the immutable GHCR index reference after checking the pins. |
| `medbun verify --image REFERENCE` | Compare the local repository digest and OCI labels with the release. |
| `medbun doctor` | Check the selected Compose project, local images, health, storage, and configuration before replacement. |
| `medbun switch --dry-run` | Run preflight and validate the proposed Bun override without saving it. |
| `medbun switch --yes` | Record rollback details, replace only the server, and wait for readiness. |
| `medbun status` | Report the running image, runtime, dependency health, storage, and rollback availability. |
| `medbun verify` | Check the running server, release identity, health, FHIR metadata, storage, and restart count without writing records. |
| `medbun verify --synthetic --disposable` | Run the complete write, restart, and rollback rehearsal in a new, isolated Docker Compose project. |
| `medbun rollback --dry-run` | Check the original digest and recovery plan. |
| `medbun rollback --yes` | Select the original official digest and health check. Verify the restored server. |

## Compose selection

Use these flags with doctor, switch, verify, rollback, or status. Never add selectors to a disposable rehearsal.

| Flag | Default |
| --- | --- |
| `-f`, `--file` | Original Compose files. Repeat in order. Without flags, use the shell's `COMPOSE_FILE` or a standard Compose file and its override. |
| `-p`, `--project`, `--project-name` | Project name from Compose. |
| `--env-file` | Compose environment file. Repeat in order. |
| `--service` | One service named `medplum-server` or using the official server image. |
| `--port` | Internal HTTP port from the server configuration, otherwise 8103. |

Use the same flags and original environment each time. The CLI stores the selected override and a private rollback record under `.medbun/PROJECT/SERVICE/` beside the first Compose file. It checks fingerprints of the original configuration and mounts. It does not save a copy of your environment. Keep the original Compose files and mounted settings available. Use a local Docker engine with one server replica, UID 1000, and either `env` or one bind-mounted `file:` configuration.

If you run `medbun verify` outside a Compose directory, it checks the local image using `MEDBUN_IMAGE` or the published digest. Pass `--image` to select that behavior explicitly.

The initial preflight uses public GitHub release metadata. New releases include a JSON block with the Medplum version and Git revision, official image, Medbun reference, Bun version, tested platform digests, check results, and Actions run ID. Older releases use the verified Dockerfile pins and index digest. Rollback uses the recorded identity and local official image without contacting GitHub.

## Output and exit codes

Add `--json` for automation. Compose commands return `passed` and `checks`. Each check has a `status` of `pass`, `warn`, or `fail` and a safe `message`. Human output uses PASS, WARNING, and BLOCKED. The release command returns `reference`. Image verification also returns `verified`.

If an interrupted switch or rollback leaves the wrong runtime active, `medbun verify` reports BLOCKED and exits with code 1. Use `medbun status` to check which runtime is running. Repeat the intended switch or rollback, then verify again.

Exit 0 means the checks passed, with possible warnings. Exit 1 means a check or operation failed. Exit 2 means the command line was invalid.

## Inspect a local build

For the original container-only preflight, supply a local candidate and the health endpoint. Use this mode for local builds without a published digest.

```sh
SERVER_ID=$(docker compose ps -q medplum-server)
medbun doctor --container "$SERVER_ID" --url http://localhost:8103 --image "$MEDBUN_IMAGE"
```

For a `file:` argument, add `--config /local/path/to/server.json` with a matching copy of the mounted JSON. This mode checks Docker metadata and the supplied health endpoint. The managed switch always requires the published image and reruns its own Compose checks.

## Recover an interrupted release

The [Release workflow](../.github/workflows/release.yml) records the resolved Dockerfile and the two tested platform digests in a `publication-<tag>` artifact before publishing the combined image. If the image exists without a public GitHub release, the next scheduled run selects recovery. Maintainers can also run Release on `main` with the affected Medplum version.

Recovery reads the original Release run on `main` and compares both platform digests with the current registry index. For releases with [signed evidence](release-evidence.md), it rechecks the original signatures, platform inventories and reports. It checks every existing asset before resuming draft creation, missing uploads or publication. The workflow skips builds, signing, registry pushes and benchmark dispatch during recovery.

The artifact must still be available. Older releases can lack this evidence. If the artifact has expired, the registry contents disagree, or a draft conflicts, inspect the original workflow and registry records. Do not repoint a published tag or substitute a newly resolved Dockerfile. A public release without a matching registry tag also stops discovery for that version.
