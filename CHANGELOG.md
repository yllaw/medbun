# Medbun packaging changes

## r3

- Keep the Medplum 5.3.1 and Bun 1.5.0 pins from r2.
- Sign the image index provenance and an SPDX SBOM for each Linux platform, AMD64 and ARM64.
- Link each platform digest to its [test evidence](docs/release-evidence.md#read-the-evidence) and include a [release verification guide](docs/release-evidence.md).

## r2

- Fix [Brotli downloads](docs/resilience.md#check-binary-transfer-encoding) that could stall on Bun 1.5.0 when the HTTP response had no bytes waiting to drain.
- Check Brotli content and checksums during rollback and automatic recovery tests on Linux AMD64 and ARM64.

## r1

- Give each Medbun build a packaging revision independent of the Medplum and Bun versions. GitHub releases include the image digest and resolved Dockerfile.
- Require a [Node to Medbun rollback rehearsal](docs/run.md#rehearse-rollback) on Linux AMD64 and ARM64 before publication.
- Add [`bun medbun.ts doctor`](docs/migration.md#3-check-the-staging-server) to check an existing staging deployment before switching.

Earlier bundled AOT images keep their original `-bundled-aot` tags.
