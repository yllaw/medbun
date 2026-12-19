import subprocess
import unittest
from unittest.mock import patch

import upstream


def release(tag, **fields):
    return dict(tag_name=tag, published_at='2026-12-17', draft=False, prerelease=False) | fields


def package(*tags):
    return {'metadata': {'container': {'tags': tags}}}


@patch.object(upstream, 'BUN_VERSION', '1.5.0')
class DiscoveryTests(unittest.TestCase):
    def test_newest_missing_release_then_catch_up(self):
        releases = [release('v5.9.0'), release('v5.10.0'), release('v5.3.0')]
        packages = [package('5.10.0-bun1.5.0-amd64', '5.10.0-bun1.4.0')]
        self.assertEqual(upstream.pending(releases, packages), ('5.10.0', '5.10.0-bun1.5.0'))
        packages.append(package('5.10.0-bun1.5.0'))
        self.assertEqual(upstream.pending(releases, packages), ('5.9.0', '5.9.0-bun1.5.0'))
        packages.append(package('5.9.0-bun1.5.0'))
        self.assertIsNone(upstream.pending(releases, packages))

    def test_only_stable_published_versions_can_be_requested(self):
        releases = [release('v5.3.1'), release('v5.3.2'), release('v5.3.3', draft=True),
                    release('v5.4.0', prerelease=True), release('v6.0.0', published_at=None),
                    release('v6.1.0-rc.0'), release('v5.3.0')]
        self.assertEqual(upstream.pending(releases, [])[0], '5.3.2')
        self.assertEqual(upstream.pending(releases, [], '5.3.1')[0], '5.3.1')
        self.assertIsNone(upstream.pending(releases, [package('5.3.1-bun1.5.0')], '5.3.1'))
        for version in ('5.3.0', '5.3.3', '5.4.0', '6.0.0', '6.1.0-rc.0', '5.3.1\nother=value'):
            with self.subTest(version=version), self.assertRaises(ValueError):
                upstream.pending(releases, [], version)

    def test_pagination_and_missing_package(self):
        with patch('upstream.subprocess.run') as run:
            run.return_value = subprocess.CompletedProcess([], 0, '[[1,2],[3]]', '')
            self.assertEqual(upstream.pages(upstream.PACKAGES), [1, 2, 3])
            run.return_value = subprocess.CompletedProcess([], 1, '', 'gh: Not Found (HTTP 404)')
            self.assertEqual(upstream.pages(upstream.PACKAGES), [])
            with self.assertRaises(RuntimeError):
                upstream.pages('releases')
            run.return_value = subprocess.CompletedProcess([], 1, '', 'gh: Forbidden (HTTP 403)')
            with self.assertRaises(RuntimeError):
                upstream.pages(upstream.PACKAGES)
