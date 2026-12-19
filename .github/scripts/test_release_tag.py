import os
import tempfile
import unittest
from contextlib import chdir
from pathlib import Path
from unittest.mock import patch
import release_tag as r


class Release(unittest.TestCase):
    def setUp(self):
        self.enterContext(chdir(self.enterContext(tempfile.TemporaryDirectory())))
        self.enterContext(patch.dict(os.environ, GITHUB_REPOSITORY="owner/project"))
        self.gh = self.enterContext(patch.object(r, "gh", return_value="Reviewed notes"))
        r.git("init", "-q", "--object-format=sha256", "-b", "main")
        r.git("config", "user.name", "Test")
        r.git("config", "user.email", "test@example.org")
        for name in r.FILES:
            path = Path(name)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.touch()
        # Keep the fixture independent of the current train.
        for name, body in zip(r.FILES[:3], [
            '[package]\nname = "packmesh"\nversion = "0.8.0"\n',
            '[[package]]\nname = "packmesh"\nversion = "0.8.0"\n',
            'pkgver=0.8.0\npkgrel=1\n',
        ]):
            Path(name).write_text(body)
        self.commit()
        r.git("tag", "v0.8.0")

    def commit(self):
        r.git("add", ".")
        r.git("commit", "-qm", "fixture")

    def rc(self):
        r.prepare("1.0.0-rc.1")
        self.assertIn("previous_tag_name=v0.8.0", self.gh.call_args.args)
        self.commit()
        r.verify("1.0.0-rc.1")
        r.git("tag", "v1.0.0-rc.1")
        self.gh.return_value = "true"

    def test_local_remote(self):
        remote = self.enterContext(tempfile.TemporaryDirectory())
        r.git('init', '-q', '--object-format=sha256', '--bare', remote)
        r.git('remote', 'add', 'origin', remote)
        r.git('push', '-q', 'origin', 'main', '--tags')
        base = r.git('rev-parse', 'main')
        for version in ('1.0.0-rc.1', '1.0.0'):
            r.git('switch', '--detach', base)
            with patch.dict(os.environ, GITHUB_REF='refs/heads/main', GITHUB_SHA=base):
                r.main('prepare', version)
            sha = r.git('rev-parse', 'HEAD')
            branch = 'refs/heads/release/1.0.0'
            with patch.dict(os.environ, GITHUB_REF=branch, GITHUB_SHA=sha, REVIEWED_SHA=base):
                with self.assertRaises(ValueError):
                    r.main('tag', version)
                os.environ['REVIEWED_SHA'] = sha
                r.main('tag', version)
                r.git('fetch', '-q', '--tags', 'origin')
                os.environ['GITHUB_REF'] = 'refs/tags/v' + version
                self.assertEqual(r.git('rev-parse', os.environ['GITHUB_REF']), sha)
                self.gh.assert_called_with('workflow', 'run', 'distribute.yml', '--ref',
                                           'v' + version, '-f', 'sha=' + sha)
                r.main('publish', version)
            self.gh.return_value = 'true'

    def test_promote(self):
        self.rc()
        Path("CHANGELOG.md").write_text("Edited")
        self.commit()
        r.prepare("1.0.0")
        self.commit()
        r.verify("1.0.0")
        self.assertEqual(Path("CHANGELOG.md").read_text(), "Edited")
        with Path("Cargo.toml").open("a") as f:
            f.write("# drift\n")
        self.commit()
        with self.assertRaises(ValueError):
            r.verify("1.0.0")

    def test_reject(self):
        for v in ["1.0.0", "0.7.0-rc.1", "1.0.0-rc.2", "1.0.0-rc.01", "1.0.0+build", "../bad"]:
            with self.subTest(v=v), self.assertRaises(ValueError):
                r.prepare(v)

    def test_fix_needs_new_rc(self):
        self.rc()
        self.gh.return_value = "false"
        with self.assertRaises(ValueError):
            r.prepare("1.0.0")
        self.gh.return_value = "true"
        Path("fix").touch()
        self.commit()
        with self.assertRaises(ValueError):
            r.prepare("1.0.0")
        self.gh.return_value = "false"
        r.prepare("1.0.0-rc.2")
        self.commit()
        r.verify("1.0.0-rc.2")
        r.git("tag", "v1.0.0-rc.2")
        with self.assertRaisesRegex(ValueError, "Previous RC not published"):
            r.prepare("1.0.0")


if __name__ == "__main__":
    unittest.main()
