"""Select one pending stable Medplum release for the hourly build."""
import json
import os
import re
import subprocess

from release import BUN_VERSION, VERSION

FIRST_RELEASE = '5.3.1'
PACKAGES = 'users/yllaw/packages/container/medbun/versions'


def pages(endpoint):
    result = subprocess.run(['gh', 'api', '--paginate', '--slurp', f'{endpoint}?per_page=100'],
                            capture_output=True, text=True, timeout=120)
    if result.returncode:
        if endpoint == PACKAGES and '(HTTP 404)' in result.stderr:
            return []
        raise RuntimeError(result.stderr.strip() or f'Could not list {endpoint}')
    return [item for page in json.loads(result.stdout) for item in page]


def numbers(version):
    return tuple(map(int, version.split('.')))


def pending(releases, packages, requested=''):
    stable = set()
    for item in releases:
        match = re.fullmatch(rf'v({VERSION})', item['tag_name'])
        if match and item['published_at'] and not item['draft'] and not item['prerelease']:
            if numbers(match[1]) >= numbers(FIRST_RELEASE):
                stable.add(match[1])
    if not stable or (requested and requested not in stable):
        raise ValueError(f'Expected a published stable Medplum release from {FIRST_RELEASE} onward')
    tags = {tag for package in packages for tag in package['metadata']['container']['tags']}
    for version in [requested] if requested else sorted(stable, key=numbers, reverse=True):
        tag = f'{version}-bun{BUN_VERSION}'
        if tag not in tags:
            return version, tag
    return None


if __name__ == '__main__':
    candidate = pending(pages('repos/medplum/medplum/releases'), pages(PACKAGES), os.getenv('VERSION'))
    if candidate:
        version, tag = candidate
        print(f'Building Medplum {version} on Bun {BUN_VERSION}')
        with open(os.environ['GITHUB_OUTPUT'], 'a') as output:
            print(f'version={version}\ntag={tag}', file=output)
    else:
        print('All requested versions are already published.')
