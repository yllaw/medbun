import { expect, test } from 'bun:test';
import { BUN_VERSION, MEDBUN_REVISION } from './release.ts';
import { PACKAGES, pages, pending } from './upstream.ts';

function release(tag_name: string) {
  return { tag_name, published_at: '2026-12-17', draft: false, prerelease: false };
}

function container(...tags: string[]) {
  return { metadata: { container: { tags } } };
}

test('discover the newest missing stable release, then catch up on older ones', () => {
  const releases = [release('v5.9.0'), release('v5.10.0'), release('v5.3.0')];
  const prefix = `5.10.0-bun${BUN_VERSION}`;
  const latest = `${prefix}-r${MEDBUN_REVISION}`;
  const older = `5.9.0-bun${BUN_VERSION}-r${MEDBUN_REVISION}`;
  const notes: ReturnType<typeof release>[] = [];
  const packages = [container(`${latest}-amd64`, `${prefix}-bundled-aot`, `${prefix}-r${MEDBUN_REVISION === '1' ? '2' : '1'}`, prefix)];
  expect(pending(releases, packages, notes)).toEqual({ version: '5.10.0', tag: latest, mode: 'build' });
  packages.push(container(latest));
  expect(pending(releases, packages, notes)).toEqual({ version: '5.10.0', tag: latest, mode: 'recover' });
  notes.push({ ...release(latest), draft: true, published_at: '' });
  expect(pending(releases, packages, notes)?.mode).toBe('recover');
  notes[0] = release(latest);
  expect(pending(releases, packages, notes)).toEqual({ version: '5.9.0', tag: older, mode: 'build' });
  packages.push(container(older));
  notes.push(release(older));
  expect(pending(releases, packages, notes)).toBeUndefined();
});

test('only published stable versions at or above the minimum can be requested', () => {
  const releases = [
    release('v5.3.1'), release('v5.3.2'), { ...release('v5.3.3'), draft: true },
    { ...release('v5.4.0'), prerelease: true }, { ...release('v6.0.0'), published_at: null },
    release('v6.1.0-rc.0'), release('v5.3.0'),
  ];
  expect(pending(releases, [], [])?.version).toBe('5.3.2');
  expect(pending(releases, [], [], '5.3.1')?.version).toBe('5.3.1');
  const tag = `5.3.1-bun${BUN_VERSION}-r${MEDBUN_REVISION}`;
  expect(pending(releases, [container(tag)], [release(tag)], '5.3.1')).toBeUndefined();
  expect(() => pending(releases, [], [release(tag)], '5.3.1')).toThrow('no matching image');
  for (const version of ['5.3.0', '5.3.3', '5.4.0', '6.0.0', '6.1.0-rc.0', '5.3.1\nother=value']) {
    expect(() => pending(releases, [], [], version)).toThrow();
  }
});

test('pagination combines all pages and treats only a missing package as empty', () => {
  const paginated = () => ({ success: true, stdout: Buffer.from('[[1,2],[3]]'), stderr: Buffer.alloc(0) });
  const missing = () => ({ success: false, stdout: Buffer.alloc(0), stderr: Buffer.from('gh: Not Found (HTTP 404)') });
  const denied = () => ({ success: false, stdout: Buffer.alloc(0), stderr: Buffer.from('gh: Forbidden (HTTP 403)') });
  expect(pages<number>(PACKAGES, paginated)).toEqual([1, 2, 3]);
  expect(pages(PACKAGES, missing)).toEqual([]);
  expect(() => pages('releases', missing)).toThrow('404');
  expect(() => pages(PACKAGES, denied)).toThrow('403');
});
