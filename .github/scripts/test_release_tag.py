import unittest
from release_tag import candidate


class TagTests(unittest.TestCase):
    def test_numeric_bump_only(self):
        self.assertEqual(candidate("0.1.9", "0.1.10", ["v0.1.9", "v1.0.0-rc.1"]), "v0.1.10")
        for version in ["0.1.9", "0.1.8", "1.0.0-rc.1", "1.0.0+build"]:
            self.assertIsNone(candidate("0.1.9", version, []))

    def test_previous_prerelease(self):
        self.assertIsNone(candidate("2.0.0-rc.1", "1.5.0", []))
        self.assertEqual(candidate("2.0.0-rc.1", "2.0.0", []), "v2.0.0")

    def test_previous_build_metadata_has_no_precedence(self):
        self.assertIsNone(candidate("2.0.0+build-1", "2.0.0", []))
        self.assertEqual(candidate("2.0.0+build-1", "2.0.1", []), "v2.0.1")
        self.assertEqual(candidate("2.0.0-rc.1+001", "2.0.0", []), "v2.0.0")

    def test_invalid_previous_fails_closed(self):
        for previous in [None, "invalid", "01.0.0", "1.0.0-rc.01", "1.0.0+bad..build"]:
            with self.subTest(previous=previous):
                self.assertIsNone(candidate(previous, "2.0.0", []))

    def test_never_retag_or_downgrade(self):
        for tag in ["v0.2.0", "v0.10.0"]:
            self.assertIsNone(candidate("0.1.1", "0.2.0", [tag]))


if __name__ == "__main__":
    unittest.main()
