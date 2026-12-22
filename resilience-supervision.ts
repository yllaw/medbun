import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Runtime } from './prototype.ts';
import { run } from './release.ts';

type Target = {
  runtime: Runtime;
  mode: 'strict' | 'supervised';
  imageId: string;
  architecture: 'amd64' | 'arm64';
};

export type ProcessReport = Target & {
  container: string;
  startedAt: string;
  finishedAt?: string;
  restartedAt?: string;
  trigger: 'survived' | 'exited' | 'observed' | 'injected' | 'unknown';
  restarts: number;
  exitCodes: readonly number[];
  exitTimes: readonly string[];
  postgresShutdown: boolean;
  passed: boolean;
};

export function verifyProcess(report: ProcessReport) {
  if (report.mode === 'strict') {
    assert.equal(report.trigger, 'survived', 'Server exited during strict recovery');
    assert.equal(report.restarts, 0);
    assert.ok(!report.restartedAt && !report.finishedAt && !report.exitCodes.length && !report.exitTimes.length);
    return;
  }
  assert.ok(report.trigger === 'observed' || report.trigger === 'injected', 'Missing restart trigger');
  assert.ok(report.restartedAt && Date.parse(report.restartedAt) > Date.parse(report.startedAt), 'Server never restarted');
  assert.ok(report.restarts > 0 && report.restarts <= 10, 'Expected one to ten Docker restarts');
  assert.equal(report.exitCodes.length, report.restarts, 'Missing Docker exit evidence');
  assert.equal(report.exitTimes.length, report.restarts, 'Missing Docker exit time');
  if (report.trigger === 'observed') assert.ok(report.postgresShutdown, 'Unexplained server exit');
  for (const [i, code] of report.exitCodes.entries()) {
    assert.equal(code, i === 0 && report.trigger === 'injected' ? 140 : 1, 'Unexpected server exit');
    const time = Date.parse(report.exitTimes[i]);
    assert.ok(time >= Date.parse(report.startedAt) && time <= Date.parse(report.restartedAt), 'Invalid Docker exit time');
  }
}

export function checkRestarts(server: string, expected: number) {
  const count = run(['docker', 'inspect', '-f', '{{.RestartCount}}', server], 10_000);
  assert.equal(count, String(expected), 'Unexpected restart outside the PostgreSQL outage');
}

export function watchServer(server: string, project: string, evidence: string, target: Target, command = run) {
  const supervised = target.mode === 'supervised';
  function inspect() {
    const info = JSON.parse(command(['docker', 'inspect', '-f', '{{json .}}', server], 10_000));
    assert.equal(info.Id, server);
    assert.equal(info.Image, target.imageId);
    assert.equal(info.Config.Labels['com.docker.compose.project'], project);
    assert.equal(info.Config.Labels['com.docker.compose.service'], 'medplum-server');
    assert.equal(info.HostConfig.PidMode, '');
    const policy = info.HostConfig.RestartPolicy;
    if (supervised) {
      assert.equal(info.HostConfig.Init, true);
      assert.equal(policy.Name, 'on-failure');
      assert.equal(policy.MaximumRetryCount, 10);
    } else {
      assert.ok(policy.Name === 'no' || policy.Name === '', 'Strict recovery requires restarts disabled');
    }
    return info;
  }
  const before = inspect();
  assert.equal(before.State.Status, 'running');
  assert.equal(before.State.OOMKilled, false);
  assert.equal(before.RestartCount, 0);
  const startedAt = before.State.StartedAt;
  const report: ProcessReport = { ...target, container: server, startedAt, trigger: 'unknown',
    restarts: 0, exitCodes: [], exitTimes: [], postgresShutdown: false, passed: false };
  const save = () => writeFileSync(join(evidence, 'process.json'), JSON.stringify(report, null, 2));
  save();

  return {
    interruptIfRunning() {
      if (!supervised) return;
      const current = inspect();
      if (current.RestartCount || current.State.Status !== 'running') return;
      assert.equal(current.State.StartedAt, startedAt);
      // Docker treats "docker kill" as an operator stop. Send SIGUSR2 through the container's init instead.
      command(['docker', 'exec', '-d', server, target.runtime, '-e', 'process.kill(1, "SIGUSR2")'], 10_000);
      report.trigger = 'injected';
    },
    record(recovered: boolean) {
      const after = inspect();
      report.restarts = after.RestartCount;
      const window = ['--since', startedAt];
      try {
        if (after.State.StartedAt !== startedAt) {
          const restartedAt = after.State.StartedAt;
          report.restartedAt = restartedAt;
          window.push('--until', restartedAt);
          const events = command(['docker', 'events', ...window, '--filter', 'container=' + server,
            '--filter', 'event=die', '--format', '{{.TimeNano}} {{index .Actor.Attributes "exitCode"}}'], 10_000);
          const exits = events ? events.split('\n').map(line => line.split(' ')) : [];
          report.exitCodes = exits.map(([, code]) => Number(code));
          report.exitTimes = exits.map(([nano]) => new Date(Number(nano.slice(0, -6))).toISOString());
          if (supervised && report.trigger !== 'injected') report.trigger = 'observed';
        } else if (after.State.Status === 'exited') {
          report.trigger = 'exited';
          report.finishedAt = after.State.FinishedAt;
          report.exitTimes = [after.State.FinishedAt];
          report.exitCodes = [after.State.ExitCode];
        } else if (after.State.Status === 'running' && !report.restarts) {
          report.trigger = 'survived';
        }
        if (report.exitCodes.length) {
          const logs = command(['docker', 'logs', ...window, server], 10_000);
          report.postgresShutdown = logs.split('\n').some(line =>
            line.includes('"msg":"Uncaught exception thrown"') && line.includes('"code":"57P01"'));
        }
        if (recovered) {
          assert.equal(after.State.Status, 'running');
          assert.equal(after.State.OOMKilled, false);
          verifyProcess(report);
          report.passed = true;
        }
        return report;
      } finally {
        save();
        if (supervised) writeFileSync(join(evidence, 'supervision.json'), JSON.stringify(report, null, 2));
        console.log(JSON.stringify(report));
      }
    },
  };
}
