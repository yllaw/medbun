import hashlib
import io
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import release

COMMIT = 'c' * 40
REFS = f"""{'a' * 40}\trefs/tags/v5.9.8
{COMMIT}\trefs/tags/v5.10.0^{{}}
{'b' * 40}\trefs/tags/v5.10.0
{'d' * 40}\trefs/tags/v6.0.0-rc.1
{'e' * 40}\trefs/tags/latest"""
MANIFEST = f'{{"digest":"sha256:{"f" * 64}"}}'
BASE = f"""ARG BUN_IMAGE=oven/bun:1.5.0@sha256:{'1' * 64}
ARG MEDPLUM_IMAGE=medplum/medplum-server:5.9.8@sha256:{'2' * 64}
ARG MEDPLUM_COMMIT={'a' * 40}
ARG MEDPLUM_SHA256={'3' * 64}
FROM ${{MEDPLUM_IMAGE}} AS upstream
ARG MEDPLUM_COMMIT
"""


def archive(version):
    body = f'{{"name":"@medplum/server","version":"{version}"}}'.encode()
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode='w:gz') as tar:
        info = tarfile.TarInfo(f'medplum-{COMMIT}/packages/server/package.json')
        info.size = len(body)
        tar.addfile(info, io.BytesIO(body))
    return stream.getvalue()


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / 'Dockerfile'
        self.path.write_text(BASE)
        dockerfile = patch.object(release, 'DOCKERFILE', self.path)
        dockerfile.start()
        self.addCleanup(dockerfile.stop)

    def test_numeric_latest_stable_and_annotated_tag(self):
        self.assertEqual(release.select_tag(REFS), ('5.10.0', COMMIT))
        self.assertEqual(release.select_tag(REFS, '5.9.8'), ('5.9.8', 'a' * 40))

    def test_transient_tag_lookup_retries_before_selecting_release(self):
        with patch('release.time.sleep'), patch('release.output', side_effect=[
            subprocess.TimeoutExpired('git', 45), subprocess.CalledProcessError(128, 'git'), REFS,
        ]):
            self.assertEqual(release.select_tag(release.release_refs()), ('5.10.0', COMMIT))

    def test_unreachable_remote_fails_without_changing_pins(self):
        with patch('release.time.sleep'), patch('release.output', side_effect=subprocess.TimeoutExpired('git', 45)) as git:
            with self.assertRaises(subprocess.TimeoutExpired):
                release.sync()
            self.assertEqual(git.call_count, 3)
            self.assertEqual(self.path.read_text(), BASE)

    def test_server_must_match_release_and_source_commit(self):
        with patch.object(release, 'MEDPLUM_VERSION', '5.10.0'), patch.dict(release.PINNED, MEDPLUM_COMMIT=COMMIT):
            release.check_server_version('5.10.0-ccccccc')
            release.check_server_version('5.10.0-cccccccc')
            for value in ('5.9.8-ccccccc', '5.10.0-abcdef0', '5.10.0-c', '5.10.0'):
                with self.subTest(value=value), self.assertRaises(ValueError):
                    release.check_server_version(value)

    def test_rejects_missing_or_malformed_tag(self):
        for refs, version in [(REFS, '6.0.0-rc.1'), (REFS, '6.0.0'), ('', None), ('bad refs/tags/v1.2.3', None)]:
            with self.subTest(version=version), self.assertRaises(ValueError):
                release.select_tag(refs, version)

    def test_sync_updates_only_release_pins_and_repeated_sync_leaves_file_alone(self):
        data = archive('5.10.0')
        expected = BASE.replace('5.9.8', '5.10.0').replace('2' * 64, 'f' * 64)
        expected = expected.replace('a' * 40, COMMIT).replace('3' * 64, hashlib.sha256(data).hexdigest())
        with patch('release.output', side_effect=[REFS, MANIFEST] * 2), \
                patch('release.urlopen', side_effect=[io.BytesIO(data), io.BytesIO(data)]):
            release.sync()
            self.assertEqual(self.path.read_text(), expected)
            stat = self.path.stat()
            release.sync('5.10.0')
            self.assertEqual(self.path.stat().st_ino, stat.st_ino)
            self.assertEqual(self.path.stat().st_mtime_ns, stat.st_mtime_ns)

    def test_failed_resolution_preserves_dockerfile(self):
        for manifest, version in [('{"digest":"bad"}', '5.10.0'), (MANIFEST, '5.9.9')]:
            with self.subTest(version=version), patch('release.output', side_effect=[REFS, manifest]), \
                    patch('release.urlopen', return_value=io.BytesIO(archive(version))):
                with self.assertRaises(ValueError):
                    release.sync()
                self.assertEqual(self.path.read_text(), BASE)

    def test_missing_or_duplicate_global_pin_is_rejected(self):
        for text in (BASE.replace('ARG MEDPLUM_COMMIT=', '# '), BASE.splitlines()[0] + '\n' + BASE):
            with self.assertRaises(ValueError):
                release.pins(text)


if __name__ == '__main__':
    unittest.main()
