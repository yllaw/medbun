#!/usr/bin/env python3
"""Resolve Medplum releases and build the runtime pinned in the Dockerfile."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile
import time
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parent
DOCKERFILE = ROOT / 'Dockerfile'
SERVER = 'medplum/medplum-server'
VERSION = r'[0-9]+\.[0-9]+\.[0-9]+'
SHA256 = r'[0-9a-f]{64}'
COMMIT = r'[0-9a-f]{40}'


def pins(text):
    header = text.partition('\nFROM ')[0]
    result = {}
    for name, pattern in {
        'BUN_IMAGE': rf'oven/bun:{VERSION}@sha256:{SHA256}',
        'MEDPLUM_IMAGE': rf'{SERVER}:{VERSION}@sha256:{SHA256}',
        'MEDPLUM_COMMIT': COMMIT,
        'MEDPLUM_SHA256': SHA256,
    }.items():
        values = re.findall(rf'^ARG {name}=(.*)$', header, re.MULTILINE)
        if len(values) != 1 or not re.fullmatch(pattern, values[0]):
            raise ValueError(f'Expected one valid global ARG {name} in Dockerfile')
        result[name] = values[0]
    return result


PINNED = pins(DOCKERFILE.read_text())
NODE_IMAGE = PINNED['MEDPLUM_IMAGE']
MEDPLUM_VERSION = NODE_IMAGE.split('@')[0].split(':')[1]
BUN_VERSION = PINNED['BUN_IMAGE'].split('@')[0].split(':')[1]
IMAGE = f'medbun:{MEDPLUM_VERSION}-bun{BUN_VERSION}'


def output(*args, timeout=None):
    return subprocess.check_output(args, cwd=ROOT, text=True, timeout=timeout).strip()


def release_refs():
    for attempt in range(3):
        try:
            return output('git', 'ls-remote', '--tags', 'https://github.com/medplum/medplum.git', 'v*', timeout=45)
        except (subprocess.TimeoutExpired, subprocess.CalledProcessError):
            if attempt == 2:
                raise
            time.sleep(2 ** attempt)


def select_tag(refs, version=None):
    tags = {}
    commits = {}
    for line in refs.splitlines():
        ref = line.removesuffix('^{}')
        match = re.fullmatch(rf'(\S+)\s+refs/tags/v({VERSION})', ref)
        if match:
            sha, tag = match.groups()
            if not re.fullmatch(COMMIT, sha):
                raise ValueError(f'Invalid Git object for v{tag}')
            if ref == line:
                tags[tag] = sha
            else:
                commits[tag] = sha
    if not tags:
        raise ValueError('No stable Medplum tags found')
    if version is None:
        version = max(tags, key=lambda v: tuple(map(int, v.split('.'))))
    if version not in tags:
        raise ValueError(f'Missing stable Medplum tag v{version}')
    return version, commits.get(version, tags[version])


def source_hash(commit, version):
    url = f'https://codeload.github.com/medplum/medplum/tar.gz/{commit}'
    digest = hashlib.sha256()
    with tempfile.TemporaryFile() as source:
        with urlopen(url, timeout=120) as response:
            while chunk := response.read(1024 * 1024):
                digest.update(chunk)
                source.write(chunk)
        source.seek(0)
        with tarfile.open(fileobj=source, mode='r:gz') as archive:
            package = json.load(archive.extractfile(f'medplum-{commit}/packages/server/package.json'))
            if package['name'] != '@medplum/server' or package['version'] != version:
                raise ValueError(f'Server package does not match v{version}')
    return digest.hexdigest()


def sync(version=None):
    original = DOCKERFILE.read_text()
    current = pins(original)
    version, commit = select_tag(release_refs(), version)
    image = f'{SERVER}:{version}'
    manifest = output('docker', 'buildx', 'imagetools', 'inspect', image, '--format', '{{json .Manifest}}')
    digest = json.loads(manifest)['digest']
    if not re.fullmatch(rf'sha256:{SHA256}', digest):
        raise ValueError(f'Invalid digest for {image}')
    updates = {
        'MEDPLUM_IMAGE': f'{image}@{digest}',
        'MEDPLUM_COMMIT': commit,
        'MEDPLUM_SHA256': source_hash(commit, version),
    }
    updated = original
    for name, value in updates.items():
        updated = re.sub(rf'^ARG {name}=.*$', f'ARG {name}={value}', updated, count=1, flags=re.MULTILINE)
    if pins(updated) != current | updates:
        raise ValueError('Could not update all Medplum pins')
    if updated != original:
        with tempfile.TemporaryDirectory(dir=DOCKERFILE.parent) as directory:
            candidate = Path(directory) / 'Dockerfile'
            candidate.write_text(updated)
            candidate.chmod(DOCKERFILE.stat().st_mode)
            if DOCKERFILE.read_text() != original:
                raise RuntimeError('Dockerfile changed while resolving the release')
            candidate.replace(DOCKERFILE)
    print(f'Medplum {version} at {commit}')


def check_server_version(version):
    release, _, revision = version.partition('-')
    if release != MEDPLUM_VERSION or len(revision) < 7 or not PINNED['MEDPLUM_COMMIT'].startswith(revision):
        raise ValueError(f'Expected Medplum {MEDPLUM_VERSION} at {PINNED["MEDPLUM_COMMIT"]}, found {version}')


def build():
    subprocess.run(['docker', 'build', '-t', IMAGE, '.'], cwd=ROOT, check=True)
    actual, server = output('docker', 'run', '--rm', '--network', 'none', '--entrypoint', 'bun', IMAGE, '-e',
                            'import { MEDPLUM_VERSION } from "@medplum/core"; console.log(Bun.version, MEDPLUM_VERSION)').split()
    if actual != BUN_VERSION:
        raise ValueError(f'Expected Bun {BUN_VERSION} in {IMAGE}, found {actual}')
    check_server_version(server)
    print(f'{IMAGE} runs Medplum {server} on Bun {actual}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('image')
    commands.add_parser('build')
    commands.add_parser('sync').add_argument('--version', metavar='X.Y.Z')
    args = parser.parse_args()
    if args.command == 'sync':
        sync(args.version)
    elif args.command == 'build':
        build()
    else:
        print(IMAGE)
