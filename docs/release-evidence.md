# Verify a Medbun release

Use this check before pinning an image in a task definition. It reads release files and registry manifests. It needs no Compose project, application configuration, AWS credentials or running server. It does not pull or start the server image.

Use a reviewed Medbun checkout with Bun, Docker Buildx and a current GitHub CLI with `gh attestation verify`. Set `TAG` to the release tag and `IMAGE` to the exact `ghcr.io/yllaw/medbun@sha256:…` **index** reference you intend to deploy. For an existing ECS service, use the image reference from the container definition. A mutable tag alone cannot establish which image ran.

```sh
set -eu
directory=$(mktemp -d)
gh release download "$TAG" --repo yllaw/medbun --dir "$directory"
bun evidence.ts "$IMAGE" "$directory"
```

Look for `Verified` followed by the exact index reference. A missing file, unexpected signer, different digest or inconsistent report stops verification. The check requires network access to the public registry and GitHub's signing trust material. It leaves the downloaded files in the temporary directory.

The first releases, including `5.3.1-bun1.5.0-r2`, predate these attestations. The check fails for them. The [CLI image check](cli.md#commands) can still compare their local image labels and release pins. It cannot establish signed provenance.

## Read the evidence

The [Release workflow](../.github/workflows/release.yml) builds one image per Linux architecture on a native runner. The [compatibility jobs](../.github/workflows/compatibility.yml) test those images, save the archives and run a pinned Syft container with networking disabled against each archive. Publication checks each archive checksum and the pushed manifest's configuration digest. It stages an index, verifies its signed evidence and promotes the same digest to the release tag.

| Release assets | What to check |
| --- | --- |
| `provenance.sigstore.json` | GitHub's signed SLSA provenance identifies the index digest, release workflow, source commit and signing run. |
| `images.json`, `Dockerfile`, `recovery.json` and `evidence.sigstore.json` | One signed statement covers the build records, resolved source and image pins, and PostgreSQL results. Each platform record gives the job ID, build attempt, tested local image ID and archive SHA-256. |
| `sbom-<arch>.spdx.json` and `sbom-<arch>.sigstore.json` | The SPDX 2.3 inventory describes the tested local image ID. The signed statement binds that inventory to its published platform manifest. Use `amd64` or `arm64`. |

The verifier uses [GitHub CLI](https://cli.github.com/manual/gh_attestation_verify) to check the bundles against `yllaw/medbun/.github/workflows/release.yml` on `refs/heads/main`, the source commit and GitHub-hosted runners. It also checks that both platform digests belong to the requested index. If ECS reports a platform digest, compare it with the corresponding `amd64` or `arm64` entry in `images.json`.

Follow the job links in the release notes for the exact compatibility and rollback results. A rerun can reuse an earlier successful platform job. Its build attempt stays visible even if the signing job ran later. Publication and [draft recovery](cli.md#recover-an-interrupted-release) reuse the tested artifacts. A local rebuild has its own identity and needs its own results.

A valid signature establishes where the evidence came from. Read [PostgreSQL recovery](resilience.md#read-the-results) separately for strict and supervised outcomes, including failed or incomplete trials. The release jobs do not run the [mixed replica or worker replacement rehearsals](distributed.md), exercise live AWS services, or establish suitability for production traffic. An SBOM lists detected components and makes no claim about their vulnerability status.

## Runtime patch policy

Medbun pins Bun by version and image digest. Maintainers review Bun updates separately from Medplum changes, update the matching toolchain and rerun both native compatibility jobs. Hourly Medplum discovery uses the reviewed Bun pin. It does not adopt new Bun patches automatically.

A packaging change with the same Medplum and Bun versions requires a new `-rN` revision and [changelog entry](../CHANGELOG.md). Keep existing tags and digests immutable. Review the new release evidence and repeat staging checks before changing a deployment pin. Medbun makes no fixed patch-time commitment.
