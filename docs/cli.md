# Install the CLI and verify a release

Start with the [migration guide](migration.md#2-match-the-medplum-release). The CLI embeds the Medplum source, official image, Bun image, and packaging revision from the Dockerfile in your checkout. For a published version, compare those pins with the Dockerfile attached to its GitHub release. The default branch can track a different version.

## Build and install

Use the pinned Bun version on the machine where you want to run the CLI. From the repository root, run

```sh
bun install-cli.ts "$HOME/.local/bin"
export PATH="$HOME/.local/bin:$PATH"
medbun --version
```

The optional directory defaults to `~/.local/bin`. The installer checks the compiled version before replacing `medbun` in that directory. The executable runs outside the checkout without a separate Bun installation. Rerun the installer after changing pins. To uninstall, remove that executable.

## Find and verify the image

```sh
set -e
MEDBUN_IMAGE=$(medbun release)
export MEDBUN_IMAGE
docker pull "$MEDBUN_IMAGE"
medbun verify --image "$MEDBUN_IMAGE"
medbun doctor --container "$SERVER_ID" --url "$BASE_URL"
```

Set `SERVER_ID` and `BASE_URL` as described in the [staging guide](migration.md#1-protect-your-data-and-rollback-image). For a file-based deployment, add the [doctor configuration flag](migration.md#3-check-the-staging-server).

- `medbun release` reads the public GitHub release for the embedded tag. It prints the immutable GHCR index reference if all release pins match.
- `medbun verify` also requires the exact repository digest in Docker's local image metadata and compares the image labels. It uses `--image`, then `MEDBUN_IMAGE`, then the published digest reference. A local source build generally has no matching registry digest. Use doctor for those builds.
- `medbun doctor` checks staging readiness using local Docker metadata and the health endpoint. It does not contact GitHub.

Add `--json` for automation. A successful release lookup returns `reference`. Verification also returns `verified: true`. Exit code 1 means the check failed, including a network error or GitHub rate limit. Exit code 2 means invalid arguments. No CLI command pulls an image, edits your configuration or starts a deployment.

## Recover an interrupted release

The [Release workflow](../.github/workflows/release.yml) records the resolved Dockerfile and the two tested platform digests in a `publication-<tag>` artifact before publishing the combined image. If the image exists without a public GitHub release, the next scheduled run selects recovery. Maintainers can also run Release on `main` with the affected Medplum version.

Recovery reads the original Release run on `main` and compares both platform digests with the current registry index. It uses the original source commit and compatibility link. It resumes draft creation, Dockerfile upload or publication as needed. The workflow skips builds, registry pushes and benchmark dispatch during recovery.

The artifact must still be available. Older releases can lack this evidence. If the artifact has expired, the registry contents disagree, or a draft conflicts, inspect the original workflow and registry records. Do not repoint a published tag or substitute a newly resolved Dockerfile. A public release without a matching registry tag also stops discovery for that version.
