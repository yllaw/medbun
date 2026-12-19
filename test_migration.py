"""Render the staging override without starting containers or accessing a deployment."""
import json
import os
from pathlib import Path
import subprocess
import unittest

ROOT = Path(__file__).resolve().parent
OVERRIDE = ROOT / 'examples' / 'compose.medbun.yaml'
BASE = {
    'services': {
        'medplum-server': {
            'image': 'medplum/medplum-server:5.3.1',
            'command': ['env'],
            'environment': {'MEDPLUM_BINARY_STORAGE': 'file:/files/'},
            'volumes': ['files:/files'],
            'ports': ['8103:8103'],
        },
        'postgres': {'image': 'postgres:16'},
    },
    'volumes': {'files': {}},
}


def render(*files, image=''):
    return subprocess.run(
        ['docker', 'compose', '-p', 'migration-test', '-f', '-', *files, 'config', '--format', 'json'],
        input=json.dumps(BASE), cwd=ROOT, env=dict(os.environ, MEDBUN_IMAGE=image),
        capture_output=True, text=True,
    )


class MigrationTests(unittest.TestCase):
    def test_only_server_image_and_pull_policy_change(self):
        base = render()
        base.check_returncode()
        expected = json.loads(base.stdout)
        image = 'medbun:local'
        expected['services']['medplum-server'].update(image=image, pull_policy='never')
        result = render('-f', OVERRIDE, image=image)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), expected)

    def test_missing_image_fails_before_replacement(self):
        result = render('-f', OVERRIDE)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('MEDBUN_IMAGE', result.stderr)
