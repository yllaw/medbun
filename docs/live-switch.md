# Switch a live deployment without stopping traffic

Use this guide to move two or more Medplum workers behind a load balancer from the official Node.js image to Medbun. New workers join before the old ones leave, so requests always have somewhere to go. For a single Docker Compose server, follow the [migration guide](migration.md) instead.

> **Keep the same Medplum version.** A version upgrade can run database migrations that the old workers and a rollback don't expect. Upgrade Medplum on Node.js first, or switch the runtime first. Test each change on its own.

## Before you start

1. Check that all workers share PostgreSQL, Redis, the Binary store, and the storage signing key. The [shared storage rehearsal](distributed.md) checks the same setup locally.
2. Find the Medbun release that matches your Medplum version and Git revision. Pin it by digest, and [verify its provenance](release-evidence.md).
3. Record the digest of the Node.js image you run now. You need it to roll back.
4. Check that PostgreSQL accepts twice your usual connections. Both sets of workers run at the same time, and each worker opens its own pool.
5. Back up PostgreSQL, Redis, and the Binary store. Restore the backup somewhere else once to prove that it works.
6. Rehearse the whole switch in staging with synthetic data, in both directions.

If a coding agent runs the migration with you, we recommend Claude Opus 5.6 at extra high effort. It ran the [production switch below](#one-production-switch). We haven't compared it with other models. Keep a person in charge of approving each production step.

## Decide whether to pause background jobs

When a worker gets the stop signal, Medplum closes its HTTP port and then waits for its active jobs. `shutdownTimeoutMilliseconds` limits the first part only. Your container platform limits the whole stop, and kills the worker when its grace period ends.

| Your jobs | What to do |
| --- | --- |
| Every job finishes within the grace period | Leave the queues running. |
| A job can run longer than the grace period | Raise the grace period above your longest job, or pause the queues. |
| `vmContextBaseUrl` points Bots at their own worker | Point it at the load balancer, or pause the queues. |

The grace period is `stop_grace_period` in Compose, `terminationGracePeriodSeconds` in Kubernetes, and [`stopTimeout`](https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_ContainerDefinition.html) in Amazon ECS. ECS defaults to 30 seconds and allows at most 120 on Fargate.

Both exceptions can change data. After a kill, another worker [picks up the stalled job](https://docs.bullmq.io/guide/workers/stalled-jobs) and runs it again from the start, so a Bot can repeat its writes. A Bot that calls its own stopping worker finds the port closed. Medplum does not retry a failed Bot unless its Subscription sets `subscription-max-attempts`.

A pause delays Subscriptions and other background work until you resume. API requests continue.

## Switch the workers

1. Record the waiting, active, delayed, and failed job counts for each queue. Record the load balancer's error count.
2. Start as many Medbun workers as you have Node.js workers. Wait until the load balancer reports every new worker healthy.
3. If you decided to pause, [pause every queue](https://docs.bullmq.io/guide/workers/pausing-queues) with BullMQ's `queue.pause()`. Wait until no job is active.
4. Drain the Node.js workers in the load balancer. Wait for their open requests to finish.
5. Stop the Node.js workers. Exit code 0 is a clean stop. Exit code 137 means the platform killed the worker, so look for a job that ran twice.
6. If you paused, resume every queue with `queue.resume()`. Wait for the waiting jobs to finish.
7. Compare the job and error counts with step 1. Read a known record, download a known file, and run a Bot.

WebSocket clients lose their connection when a worker stops. Check that yours reconnect.

A rolling deployment does steps 2, 4, and 5 for you. Set it to keep 100% of the workers healthy, allow 200% during the change, and roll back on failure. In ECS these are `minimumHealthyPercent`, `maximumPercent`, and the deployment circuit breaker. If you decided to pause, pause the queues before you start the deployment. Resume them after the old workers stop.

## Watch, and keep the rollback ready

Watch errors, failed jobs, memory, and database load through at least one busy period.

To roll back, repeat the same steps with the recorded Node.js digest. Both runtimes use the same data, so leave the backup alone. Restoring it would discard every write since the switch.

## Keep the next deployment on Medbun

Change the image in the configuration that your routine deployments use. Otherwise the next one puts Node.js back. After that deployment, check which image each worker runs.

## One production switch

In December 2026, one operator and a coding agent moved two Medplum 5.3.1 workers in separate zones from Node.js to Medbun with a rolling deployment. They had rehearsed both directions in staging that day.

- **Requests.** The load balancer recorded no server errors. All 2,511 health checks during the switch passed.
- **Jobs.** As a precaution, the queues stayed paused for the whole replacement, 10 minutes 29 seconds. Two jobs waited and ran afterward. The failed count did not change.
- **Memory.** Use fell from about 24% of each worker's limit to about 4%. The Medbun figure comes from the first hours after the switch.

Traffic was light. The first two business hours had 967 reads and 347 writes. One deployment can't show how yours behaves under load, and we make no speed claim from it.

The [live switch rehearsal](distributed.md#test-a-live-switch-behind-a-load-balancer) tests the same method under steady synthetic traffic, with the queues running and paused.
