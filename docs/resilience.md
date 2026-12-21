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

## Read the results

The script prints the path to `artifacts/medbun-resilience-*/evidence/`. Each service report counts attempts and errors during interruption and recovery. `duringOutage` counts attempts completed while the service was confirmed down. `recoveryMs` measures time from the client observing the start signal until the first successful write. The report also lists cumulative verified writes and Task effects.

A timeout leaves the outcome of that unacknowledged write unknown. The test checks completed queue effects and fresh deliveries. It cannot establish whether in-flight jobs survive a crash, whether late retries occur, or how long a production restore takes. Use your own staging data volumes, routing and backup procedures to measure recovery objectives.

The [Resilience workflow](../.github/workflows/resilience.yml) runs each Monday, on request, and on pull requests that change the rehearsal. Each runner uploads the JSON reports without the database or binary files.
