# Releasing PackMesh

Merge feature PRs to `main`. Every main push builds a development image (`edge`,
`sha-<short>`, `main`, full SHA). Keep one train active at a time. Restrict changes
to `release/*`, `v*` tags and workflow files to trusted maintainers. Permit the
release workflow to create tags and fast-forward release branches; prohibit force pushes.

## Cut, test and promote

1. After green checks on main, **Automatic release candidates** cuts a branch
   such as `release/0.9.0` and tags `v0.9.0-rc.1` atomically. A higher Cargo
   version selects the target; otherwise the next patch is used. Update Cargo,
   the lockfile and PKGBUILD together for an explicit bump. While a train is
   active, further main changes wait for a future train. The stabilization
   merge itself does not start one.
2. Each RC gets generated notes in `CHANGELOG.md` and updated package versions.
   The job explicitly dispatches **Distribute approved tag** because pushes by
   `GITHUB_TOKEN` do not start push workflows. It retests the tagged commit,
   publishes an exact GHCR tag and a GitHub prerelease with signed Arch and
   Debian packages. It does not move `latest` or update the stable Pacman repo.
3. Test on a designated machine only. Stable is the default installer channel;
   opt into each beta explicitly from a reviewed checkout:
   `bash packaging/install.sh --channel beta --version 0.9.0-rc.1`.
   RC agents require manual upgrades, including the return to stable.
   An RC server does not offer automatic agent upgrades. Test against the
   matching server image in an isolated environment, including migration.
4. Merge fixes into `release/0.9.0`. Green checks trigger `0.9.0-rc.2`, etc.
   Each RC refreshes the notes. Edit `CHANGELOG.md` alone after the final RC
   to preserve editorial changes without triggering another candidate.
5. After acceptance, use Actions → **Prepare or approve release** to manually
   **prepare** `0.9.0` from main, then **approve** `0.9.0`
   from `release/0.9.0` with the new reviewed SHA. Stable requires a published
   RC. Only notes and exact version substitutions may differ. Packages and
   images are rebuilt with stable version strings, not renamed RC binaries.
6. Review the stabilization PR back to main. Use a **merge commit** so that the
   next release descends from the stable tag. If Actions cannot open PRs,
   open it manually using the warning link. Delete the branch after merging.
   Nothing auto-merges. Deployment is managed independently by consumers.

For an urgent patch, branch `hotfix/<issue>` from the last stable tag. To avoid
shipping unrelated main changes, first create the next `release/X.Y.Z` from
that tag and merge the fix there. An existing release branch takes precedence
over main even for RC 1. Follow the same RC and promotion process.

## Where notes come from

GitHub's generate-notes API compares the latest stable tag with the source
commit. It uses merged PR titles, authors and links, not AI summaries or the
full PR descriptions. Write titles for users. `.github/release.yml` groups
labels; `skip-changelog` hides housekeeping. Review missing items, breaking
changes and migrations manually. Stable preserves the edited notes and updates
the comparison link. Earlier notes remain in GitHub Releases and git history.

## Permissions and recovery

Use the existing signing secrets for native releases. Never pass the signing
key to pull request builds. Publishing requires no deployment credentials.

Never move a tag. If dispatch fails, approve the same tag and SHA again while
its branch is unchanged. For a failed distribution retry failed jobs in that
run; inspect partial uploads first. If code needs changes, cut a new candidate.
