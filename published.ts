import { checkLabels, IMAGE, PINNED, pins } from './release.ts';

export const repository = 'yllaw/medbun';
export const registry = 'ghcr.io/' + repository;
export const tag = IMAGE.slice('medbun:'.length);

export function publishedImage(release: { tag_name: string; body: string; draft: boolean; prerelease: boolean }) {
  if (release.tag_name !== tag || release.draft !== false || release.prerelease !== false) {
    throw new Error('Expected the stable Medbun release ' + tag);
  }
  const body = release.body.replaceAll('\r\n', '\n');
  const matches = body.match(/(?<=`)ghcr\.io\/yllaw\/medbun@sha256:[0-9a-f]{64}(?=`)/g);
  if (matches?.length !== 1 || !Bun.deepEquals(pins(body), PINNED)) {
    throw new Error('Published image or release pins do not match this CLI');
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
