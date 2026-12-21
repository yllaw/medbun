import { appendFileSync } from 'node:fs';
import { BUN_VERSION, imageTag } from './release.ts';

export const PACKAGES = 'users/yllaw/packages/container/medbun/versions';
const FIRST_RELEASE = '5.3.1';
type Release = { tag_name: string; published_at: string | null; draft: boolean; prerelease: boolean };
type Container = { metadata: { container: { tags: string[] } } };

export function pages<T>(endpoint: string, request: () => { success: boolean; stdout: Buffer; stderr: Buffer } = () =>
  Bun.spawnSync(['gh', 'api', '--paginate', '--slurp', endpoint + '?per_page=100'], { timeout: 120_000 })) {
  const result = request();
  if (!result.success) {
    const message = result.stderr.toString();
    if (endpoint === PACKAGES && message.includes('(HTTP 404)')) return [];
    throw new Error(message || `Could not list ${endpoint}`);
  }
  return (JSON.parse(result.stdout.toString()) as T[][]).flat();
}

export function pending(releases: Release[], packages: Container[], notes: Release[], requested = '') {
  const versions = releases.flatMap(({tag_name, published_at, draft, prerelease}) => {
    const version = /^v(\d+\.\d+\.\d+)$/.exec(tag_name)?.[1];
    return version && published_at && !draft && !prerelease && Bun.semver.order(version, FIRST_RELEASE) >= 0
      ? [version] : [];
  });
  if (!versions.length || (requested && !versions.includes(requested))) {
    throw new Error(`Expected a published stable Medplum release from ${FIRST_RELEASE} onward`);
  }
  const published = new Set(packages.flatMap(pkg => pkg.metadata.container.tags));
  const complete = new Set(notes.filter(r => r.published_at && !r.draft && !r.prerelease).map(r => r.tag_name));
  for (const version of requested ? [requested] : versions.sort(Bun.semver.order).reverse()) {
    const tag = imageTag(version);
    if (!published.has(tag)) {
      if (complete.has(tag)) throw new Error('Published release has no matching image: ' + tag);
      return { version, tag, mode: 'build' };
    }
    if (!complete.has(tag)) return { version, tag, mode: 'recover' };
  }
}

if (import.meta.main) {
  const next = pending(pages<Release>('repos/medplum/medplum/releases'), pages<Container>(PACKAGES),
    pages<Release>('repos/yllaw/medbun/releases'), Bun.env.VERSION);
  if (next) {
    const output = Bun.env.GITHUB_OUTPUT;
    if (!output) throw new Error('Missing GITHUB_OUTPUT');
    console.log(`${next.mode} Medplum ${next.version} on Bun ${BUN_VERSION}`);
    appendFileSync(output, `version=${next.version}\ntag=${next.tag}\nmode=${next.mode}\n`);
  } else {
    console.log('All requested versions are already published.');
  }
}
