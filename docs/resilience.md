# Test service recovery under load

Run from the repository root with Bun 1.5.0 and Docker Compose v2 or later.

```sh
bun release.ts build
bun resilience.ts
```

The [rehearsal](../resilience.ts) creates a uniquely named Compose project with synthetic data, an internal network and no published ports. Redis uses an append-only file for this test. The script stops services only in this project. It removes its containers and volumes on exit.

## What to expect

A separate client creates Patients throughout three planned interruptions. The test stops Medbun, PostgreSQL and Redis one at a time. It confirms a clean exit and waits for two requests to finish while the service is stopped before restarting it. Writes use fresh connections and a three-second deadline. Failed requests can include HTTP 400 while PostgreSQL shuts down. The client records each outcome and never retries a Patient identifier.

After each restart, writes must resume within 90 seconds. The client checks a second write, signs in again, compares every acknowledged Patient with its original identifier, and checks a Binary by length, media type and SHA-256. It triggers a new queued subscription and looks up all the Task markers again. Each must still have one completed Task with the original ID. The host checks server, PostgreSQL and Redis health.

Finally, the test stops the server, dumps PostgreSQL and restores the dump into a new database. It copies the binary backup into a fresh directory, starts an empty Redis instance and brings Medbun back. The client repeats the read and subscription checks. Look for `Restored database, files and Task effects verified` in the output.

## Check Binary transfer encoding

The storage test requests `Accept-Encoding: identity` and checks that it received uncompressed bytes. To test a compressed transfer, select an encoding in the manual workflow or run one of these commands. The client requires the requested encoding and still checks the decoded length and SHA-256.

```sh
MEDBUN_BINARY_ENCODING=gzip bun resilience.ts
MEDBUN_BINARY_ENCODING=br bun resilience.ts
```

**Known limitation on Medbun 5.3.1-bun1.5.0-r1.** After a restart on local Linux ARM64, the first Brotli download of a 262,161-byte synthetic Binary sometimes stalled. A separate probe stopped receiving compressed data at 262,144 bytes, even with automatic decompression disabled. The issue occurred with a host bind mount and a Docker volume. The same check completed with gzip and identity in these trials. The underlying cause is still open.

Test the encodings your clients and proxy negotiate before rollout. If a download stalls, request identity for Binary reads and verify the full response before retrying with compression. A passing identity run provides no evidence about Brotli. The usual smoke and rollback checks keep the client's default negotiation.

## Read the results

The script prints the path to `artifacts/medbun-resilience-*/evidence/`. Each service report counts attempts and errors during interruption and recovery. `duringOutage` counts attempts completed while the service was confirmed down. `recoveryMs` measures time from the client observing the start signal until the first successful write. The report also lists cumulative verified writes and Task effects.

A timeout leaves the outcome of that unacknowledged write unknown. The test checks completed queue effects and fresh deliveries. It cannot establish whether in-flight jobs survive a crash, whether late retries occur, or how long a production restore takes. Use your own staging data volumes, routing and backup procedures to measure recovery objectives.

The [Resilience workflow](../.github/workflows/resilience.yml) runs each Monday, on request, and on pull requests that change the rehearsal. Each runner uploads the JSON reports without the database or binary files.
