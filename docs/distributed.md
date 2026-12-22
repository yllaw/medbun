# Rehearse a rolling replacement with shared storage

Use this rehearsal to check how two replicas of the same Medbun image handle each other's data. Run it from the repository root with Bun 1.5.0, Docker BuildKit, and Compose v2 or later.

```sh
bun release.ts build
bun distributed.ts
```

The [test stack](../compose.distributed.yaml) uses synthetic data, fixed local credentials, and an internal network with no published ports. Each run creates a separate Compose project with PostgreSQL, Redis, and a SeaweedFS S3 bucket. Keep these settings out of your deployment.

## What the rehearsal checks

1. The first replica, `blue`, finishes startup and migrations before `green` joins. Both use the same image ID and share a signing key generated for this run.
2. With both replicas running, `blue` uploads a Binary, obtains a signed download URL, and triggers a subscription. A queued Bot creates a Task. The probe on `green` verifies the results.
3. The test stops `blue` and checks its exit status. While `blue` is offline, `green` reads the existing data and processes another upload and subscription.
4. A new `blue` container must pass its health check and read both sets of data. The test repeats the swap for `green`. Both replacements must read all three sets.

Each probe runs inside its target replica. The name `server` resolves to loopback there, so a peer cannot answer on its behalf. The probe checks the Patient identifier and requires one completed Task with the original ID for each marker. It compares the Binary's media type, length, and SHA-256 through the FHIR API, the original signed URL, and a direct S3 download.

Expect `Distributed deployment passed both rolling replacements.` after cleanup. A failed check exits with a nonzero status. The script removes its containers, volumes, and temporary files on success or failure.

## Test AWS configuration with Bun and Node

Build Medbun and pull the matching official Node image as in [Rehearse rollback](run.md#rehearse-rollback). Then run the mixed replica test.

```sh
bun aws.ts
```

The [Compose override](../compose.aws.yaml) adds a local [AWS configuration service](../aws-config.ts) to the isolated stack. You need no AWS account or credentials. The service generates one encrypted signing key for the run. Both images use Medplum's `aws:…,env` loader.

1. Each image reads two Parameter Store pages and fetches the database secret from Secrets Manager. With the required Redis secret missing, startup must fail with the expected error. The test checks the captured output for the synthetic password, key and passphrase without printing the logs.
2. With both secrets available, each image must serve requests and sign URLs on port `8103`. The environment overrides both the port and the base URL from Parameter Store, which specify `9103`. The test counts page and secret requests again after each replacement.
3. Bun signs Medplum upload and download URLs for a Binary. Node accepts the PUT. The test repeats this in reverse after replacing Bun. It checks the media type, length and SHA-256 through FHIR, the original signed download URL and a direct S3 read from SeaweedFS.
4. Before each replacement, a Bot leaves a Task in progress. Either worker can make the first attempt. After the outgoing process exits cleanly, Redis must still hold the delayed job. The surviving worker must complete the same Task on the second attempt and drain the queue. Each replacement must read all earlier uploads.

Look for `AWS configuration and mixed replica checks passed.` after cleanup. The rehearsal leaves AWS task credentials, IAM policies and managed AWS services untested.

## How to interpret a result

If a signed URL fails on a peer, check that both replicas use the same signing key and passphrase. The rehearsal keeps both values only for the run. In staging, keep them stable through replacements and verify existing downloads before restoring traffic.

This test samples requests while one server is offline. It cannot establish uninterrupted availability through a load balancer or rule out late retries. To test a job that still needs a retry when the server stops, [replace a worker between subscription attempts](run.md#replace-a-worker-between-subscription-attempts). Repeat the [production checks](self-hosting.md#production-criteria) with your own routing and storage service.

The [Distributed deployment workflow](../.github/workflows/distributed.yml) runs on Linux AMD64 and ARM64 each Monday, on request, and on pull requests that change the rehearsal.
