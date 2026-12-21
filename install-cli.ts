import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { tag } from './published.ts';
import { BUN_VERSION, IMAGE, PINNED, run } from './release.ts';

if (Bun.version !== BUN_VERSION) throw new Error('Build with Bun ' + BUN_VERSION);
if (Bun.argv.length > 3) throw new Error('Usage: bun install-cli.ts [bin-directory]');
const bin = resolve(Bun.argv[2] ?? join(homedir(), '.local/bin'));
mkdirSync(bin, { recursive: true });
const temp = mkdtempSync(join(bin, '.medbun-'));
try {
  const cli = join(temp, 'medbun');
  const args = Object.entries(PINNED).map(([key, value]) => 'ARG ' + key + '=' + value).join('\n');
  run([process.execPath, 'build', '--compile', '--no-compile-autoload-dotenv', '--no-compile-autoload-bunfig',
    '--define', 'MEDBUN_BUILD_PINS=' + JSON.stringify(args), 'medbun.ts', '--outfile', cli]);
  chmodSync(cli, 0o755);
  if (run([cli, '--version']) !== tag) throw new Error('The compiled CLI has the wrong release pins');
  renameSync(cli, join(bin, 'medbun'));
  console.log('Installed ' + join(bin, 'medbun') + ' for ' + IMAGE);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
