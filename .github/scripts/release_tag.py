"""Prepare a release branch or verify the exact reviewed tree before publishing."""
import os
import re
import subprocess
import sys
import tomllib
from pathlib import Path

FILES = ('Cargo.toml', 'Cargo.lock', 'packaging/arch/PKGBUILD', 'CHANGELOG.md')
CORE = r'(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}'


def git(*args):
    return subprocess.check_output(['git', *args], text=True).strip()


def gh(*args):
    return subprocess.check_output(['gh', *args], text=True).strip()


def require(ok, message):
    if not ok:
        raise ValueError(message)


def parse(version):
    match = re.fullmatch(f'({CORE})(?:-rc[.]([1-9][0-9]*))?', version)
    if not match:
        raise ValueError('Expected X.Y.Z or X.Y.Z-rc.N')
    return match[1], int(match[2] or 0)


def numeric(core):
    return tuple(map(int, core.split('.')))


def previous(version, preparing):
    core, rc = parse(version)
    tags = set(git('tag', '-l', 'v*').splitlines())
    if 'v' + version in tags:
        require(not preparing and git('rev-parse', 'refs/tags/v' + version) == git('rev-parse', 'HEAD'),
                'Tag already exists at another commit or is already prepared')
        tags.remove('v' + version)
    stable = max((t[1:] for t in tags if re.fullmatch('v' + CORE, t)), key=numeric)
    require(numeric(core) > numeric(stable), 'Not newer than latest stable')
    git('merge-base', '--is-ancestor', 'refs/tags/v' + stable, 'HEAD')
    last = max((int(t.split('-rc.')[1]) for t in tags
                if re.fullmatch('v' + re.escape(core) + r'-rc\.[1-9][0-9]*', t)), default=0)
    require(rc == last + 1 if rc else last > 0, 'Expected next RC or promotion of a published RC')
    prior = f'v{core}-rc.{last}'
    if last:
        git('merge-base', '--is-ancestor', 'refs/tags/' + prior, 'HEAD')
    # A failed distribution can be superseded, but never promoted.
    if not rc:
        require(gh('release', 'view', prior, '--json', 'isDraft,isPrerelease', '--jq',
                   '.isPrerelease and (.isDraft | not)') == 'true', 'Previous RC not published')
    return 'v' + stable, prior


def rendered(source, version):
    manifest, lock, pkg = [subprocess.check_output(['git', 'show', f'{source}:{name}']).decode()
                           for name in FILES[:3]]
    old = tomllib.loads(manifest)['package']['version']
    require(numeric(parse(old)[0]) <= numeric(parse(version)[0]), 'Version regression')
    result = []
    for body, prefix, before, after in [
        (manifest, 'name = "packmesh"\nversion = ', f'"{old}"', f'"{version}"'),
        (lock, 'name = "packmesh"\nversion = ', f'"{old}"', f'"{version}"'),
        (pkg, 'pkgver=', old.replace('-rc.', 'rc'), version.replace('-rc.', 'rc')),
    ]:
        needle = prefix + before + '\n'
        require(body.count(needle) == 1, 'Inconsistent package versions')
        result.append(body.replace(needle, prefix + after + '\n'))
    return result


def prepare(version):
    stable, prior = previous(version, True)
    core, rc = parse(version)
    sha = git('rev-parse', 'HEAD')
    if rc:
        notes = gh('api', f'repos/{os.environ["GITHUB_REPOSITORY"]}/releases/generate-notes',
                   '-f', 'tag_name=v' + version, '-f', 'previous_tag_name=' + stable,
                   '-f', 'target_commitish=' + sha, '--jq', '.body')
    else:
        require(not git('diff', '--name-only', 'refs/tags/' + prior, 'HEAD', '--', '.',
                        ':(exclude)CHANGELOG.md'), 'Source changed; prepare another RC')
        notes = Path(FILES[-1]).read_text().replace('...' + prior, '...v' + core)
    require(notes.strip(), 'Empty release notes')
    for name, body in zip(FILES, [*rendered('HEAD', version), notes]):
        path = Path(name)
        require(path.is_file() and not path.is_symlink() and path.resolve() == Path.cwd() / path,
                'Expected regular release file')
        path.write_text(body)


def verify(version):
    _, prior = previous(version, False)
    _, rc = parse(version)
    source = 'HEAD' if rc else 'refs/tags/' + prior
    if not rc:
        changed = git('diff', '--no-renames', '--name-only', source, 'HEAD').splitlines()
        require(set(changed) <= set(FILES), 'Untested changes since last RC')
    for name, expected in zip(FILES[:3], rendered(source, version)):
        require(Path(name).read_bytes() == expected.encode(), 'Unexpected change in ' + name)
    for name in FILES:
        require(git('ls-tree', 'HEAD', name).startswith('100644 blob '), 'Unexpected file mode')
    require(Path(FILES[-1]).read_text().strip(), 'Missing notes')


def main(action, version):
    core, rc = parse(version)
    branch = 'release/' + core
    remote = 'refs/remotes/origin/' + branch
    sha = git('rev-parse', 'HEAD')
    require(sha == os.environ['GITHUB_SHA'], 'Unexpected checkout')
    ref = os.environ['GITHUB_REF']
    tag = 'v' + version
    if action == 'prepare':
        require(ref == 'refs/heads/main', 'Prepare from main')
        if rc != 1 or git('branch', '-r', '--list', 'origin/' + branch):
            git('switch', '--detach', remote)
        prepare(version)
        git('add', '--', *FILES)
        git('commit', '-m', 'Prepare ' + tag)
        git('push', 'origin', 'HEAD:refs/heads/' + branch)
        print(branch, git('rev-parse', 'HEAD'))
    else:
        require(sha == os.environ['REVIEWED_SHA'] == git('rev-parse', remote), 'Stale approval')
        verify(version)
        if action == 'tag':
            require(ref == 'refs/heads/' + branch, 'Wrong release branch')
            if not git('tag', '--list', tag):
                git('push', 'origin', 'HEAD:refs/tags/' + tag)
            gh('workflow', 'run', 'distribute.yml', '--ref', tag, '-f', 'sha=' + sha)
        else:
            require(action == 'publish' and ref == 'refs/tags/' + tag, 'Wrong release tag')
            require(git('rev-parse', ref) == sha, 'Unexpected tag target')


if __name__ == '__main__':
    main(*sys.argv[1:])
