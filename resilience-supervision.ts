import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run } from './release.ts';

type Trigger = 'observed' | 'injected';
type SupervisionReport = {
  container: string;
  startedAt: string;
  restartedAt: string;
  trigger: Trigger;
  restarts: number;
  exitCodes: readonly number[];
  postgresShutdown: boolean;
};

export function verifySupervision(report: SupervisionReport) {
  assert.ok(Date.parse(report.restartedAt) > Date.parse(report.startedAt), 'Server never restarted');
  assert.ok(report.restarts > 0 && report.restarts <= 10, 'Expected one to ten Docker restarts');
  assert.equal(report.exitCodes.length, report.restarts, 'Missing Docker exit evidence');
  if (report.trigger === 'observed') assert.ok(report.postgresShutdown, 'Unexplained server exit');
  for (const [i, code] of report.exitCodes.entries()) {
    assert.equal(code, i === 0 && report.trigger === 'injected' ? 140 : 1, 'Unexpected server exit');
  }
}

export function checkRestarts(server: string, expected: number) {
  const count = run(['docker', 'inspect', '-f', '{{.RestartCount}}', server], 10_000);
  assert.equal(count, String(expected), 'Unexpected restart outside the PostgreSQL outage');
}

export function watchServer(server: string, project: string, evidence: string) {
  function inspect() {
    const info = JSON.parse(run(['docker', 'inspect', '-f', '{{json .}}', server], 10_000));
    assert.equal(info.Id, server);
    assert.equal(info.Config.Labels['com.docker.compose.project'], project);
    assert.equal(info.Config.Labels['com.docker.compose.service'], 'medplum-server');
    assert.equal(info.HostConfig.Init, true);
    assert.equal(info.HostConfig.PidMode, '');
    assert.equal(info.HostConfig.RestartPolicy.Name, 'on-failure');
    assert.equal(info.HostConfig.RestartPolicy.MaximumRetryCount, 10);
    assert.equal(info.State.OOMKilled, false);
    return info;
  }
  const before = inspect();
  assert.equal(before.State.Status, 'running');
  assert.equal(before.RestartCount, 0);
  const startedAt = before.State.StartedAt;
  let trigger: Trigger = 'observed';

  return {
    interruptIfRunning() {
      const current = inspect();
      if (current.RestartCount || current.State.Status !== 'running') return;
      assert.equal(current.State.StartedAt, startedAt);
      // Docker treats "docker kill" as an operator stop. Send SIGUSR2 through the container's init instead.
      run(['docker', 'exec', '-d', server, 'bun', '-e', 'process.kill(1, "SIGUSR2")'], 10_000);
      trigger = 'injected';
    },
    record(): SupervisionReport {
      const after = inspect();
      const restartedAt = after.State.StartedAt;
      const window = ['--since', startedAt, '--until', restartedAt];
      const exits = run(['docker', 'events', ...window, '--filter', 'container=' + server,
        '--filter', 'event=die', '--format', '{{index .Actor.Attributes "exitCode"}}'], 10_000);
      const logs = run(['docker', 'logs', ...window, server], 10_000);
      const report = {
        container: server, startedAt, restartedAt, trigger, restarts: after.RestartCount,
        exitCodes: exits ? exits.split('\n').map(Number) : [],
        postgresShutdown: logs.split('\n').some(line => line.includes('"msg":"Uncaught exception thrown"') && line.includes('"code":"57P01"')),
      };
      writeFileSync(join(evidence, 'supervision.json'), JSON.stringify(report, null, 2));
      console.log(JSON.stringify(report));
      return report;
    },
  };
}
