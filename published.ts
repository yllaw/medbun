import { checkLabels, IMAGE, imageTag, MEDPLUM_VERSION, PINNED, pins } from './release.ts';

export const repository = 'yllaw/medbun';
export const registry = 'ghcr.io/' + repository;
export const tag = IMAGE.slice('medbun:'.length);

export function compatibility(build: typeof PINNED, reference: string, platforms: Record<string, string>, run: number) {
  const { MEDPLUM_IMAGE: official, MEDPLUM_COMMIT: revision, BUN_IMAGE: bunImage } = build;
  const version = (image: string) => image.split(':')[1].split('@')[0];
  if (!Number.isSafeInteger(run) || run <= 0 || platforms.amd64 === platforms.arm64 ||
      ![platforms.amd64, platforms.arm64].every(value => /^sha256:[0-9a-f]{64}$/.test(value))) {
    throw new Error('Invalid compatibility evidence');
  }
  return {
    medplum: version(official), revision, official, reference, bun: version(bunImage),
    platforms: { amd64: platforms.amd64, arm64: platforms.arm64 },
    checks: { compatibility: 'passed', rollback: 'passed', run },
  };
}

export function publishedImage(release: { tag_name: string; body: string; draft: boolean; prerelease: boolean },
  revision = PINNED.MEDBUN_REVISION) {
  const expected = imageTag(MEDPLUM_VERSION, revision);
  if (release.tag_name !== expected || release.draft !== false || release.prerelease !== false) {
    throw new Error('Expected the stable Medbun release ' + expected);
  }
  const body = release.body.replaceAll('\r\n', '\n');
  const matches = body.match(/(?<=`)ghcr\.io\/yllaw\/medbun@sha256:[0-9a-f]{64}(?=`)/g);
  if (matches?.length !== 1 || !Bun.deepEquals(pins(body), { ...PINNED, MEDBUN_REVISION: revision })) {
    throw new Error('Published image or release pins do not match this CLI');
  }
  if (body.includes('```json')) {
    const blocks = [...body.matchAll(/^```json\n([^]+?)\n```$/gm)];
    if (blocks.length !== 1) throw new Error('Ambiguous compatibility metadata');
    const data = JSON.parse(blocks[0][1]);
    const expected = compatibility(PINNED, matches[0], data.platforms, data.checks.run);
    if (!Bun.deepEquals(data, expected)) throw new Error('Inconsistent compatibility metadata');
  }
  return matches[0];
}

export async function lookupImage() {
  const response = await fetch('https://api.github.com/repos/' + repository + '/releases/tags/' + tag,
    { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error('GitHub release lookup failed for ' + tag + ' (HTTP ' + response.status + ')');
  return publishedImage(await response.json());
}

export function verifyImage(image: { digests: string[] | null; labels: Record<string, string> }, expected: string) {
  if (!image.digests?.includes(expected)) throw new Error('Local image does not match ' + expected);
  checkLabels(image.labels);
}
