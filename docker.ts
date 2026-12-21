import { posix } from 'node:path';

export type Check = { status: 'pass' | 'warn' | 'fail'; message: string };
export type Container = {
  user: string; path: string; hash: string; restarts: number; health?: string; running: boolean; image: string; entrypoint: string[]; cmd: string[] | null; cwd: string;
  storage?: string; mounts: { Type: string; Name?: string; Source?: string; Destination: string; RW: boolean }[];
};
export type Image = {
  user: string; id: string; digests: string[]; os: string; arch: string; entrypoint: string[]; cwd: string;
  labels: Record<string, string>;
};

export const containerFormat = `{"user":{{json .Config.User}},"path":{{json .Path}},"hash":{{json (index .Config.Labels "com.docker.compose.config-hash")}},
"restarts":{{.RestartCount}},{{if .State.Health}}"health":{{json .State.Health.Status}},{{end}}"running":{{json .State.Running}},"image":{{json .Image}},
"entrypoint":{{json .Config.Entrypoint}},"cmd":{{json .Config.Cmd}},"cwd":{{json .Config.WorkingDir}},
"mounts":{{json .Mounts}}{{range .Config.Env}}{{if eq (index (split . "=") 0) "MEDPLUM_BINARY_STORAGE"}},"storage":{{json .}}{{end}}{{end}}}`;
export const imageFormat = `{"user":{{json .Config.User}},"id":{{json .Id}},"digests":{{json .RepoDigests}},"os":{{json .Os}},"arch":{{json .Architecture}},
"entrypoint":{{json .Config.Entrypoint}},"cwd":{{json .Config.WorkingDir}},"labels":{{json .Config.Labels}}}`;

export function mountAt(server: Container, path: string) {
  const target = posix.resolve(server.cwd, path);
  return server.mounts.filter(({ Destination }) => target === Destination || target.startsWith(Destination + '/'))
    .sort((a, b) => b.Destination.length - a.Destination.length)[0];
}
