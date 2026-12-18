# Releasing PackMesh

Merge feature PRs to `main`. Every main push builds a development image (`edge`,
`sha-<short>`, `main`, full SHA), **not** a GitHub Release. Do not bump versions
in feature PRs. Keep one train active at a time. Restrict changes to `release/*`,
`v*` tags and workflow files to trusted maintainers. Permit the release workflow
to create tags and fast-forward release branches; prohibit force pushes.

## Cut, test and promote

1. In Actions → **Prepare or approve release**, choose `main`, `prepare`,
   `0.9.0-rc.1` (example). This cuts `release/0.9.0` from that main commit,
   updates Cargo, the lockfile and PKGBUILD, and writes `CHANGELOG.md`.
   No tag or packages yet. Review the diff, including the notes. Submit changes
   to the release branch via PR. Copy its full current commit SHA.
2. In the same workflow select **the release branch**, `approve`, the same
   version and that SHA. Checks run before tagging. The tag job dispatches
   **Distribute approved tag** explicitly because pushes by `GITHUB_TOKEN` do
   not start push workflows. Check both runs. The RC gets an exact GHCR tag
   and a GitHub prerelease with signed Arch and Debian packages. It does not
   move `latest`, update the stable Pacman repository or open a deployment PR.
3. Test on a designated machine only. Stable is the default installer channel;
   opt into each beta explicitly from a reviewed checkout:
   `bash packaging/install.sh --channel beta --version 0.9.0-rc.1`.
   RC agents require manual upgrades, including the return to stable.
   An RC server does not offer automatic agent upgrades. Test against the
   matching server image in an isolated environment, including migration.
4. Merge fixes into `release/0.9.0` and repeat steps 1–3 with `0.9.0-rc.2`,
   etc. Always dispatch **prepare from main**; later preparations use the
   existing release branch, not new features on main. Each RC refreshes the
   notes, so reapply editorial changes if necessary.
5. After acceptance, **prepare** `0.9.0` from main, then **approve** `0.9.0`
   from `release/0.9.0` with the new reviewed SHA. Stable requires a published
   RC. Only notes and exact version substitutions may differ. Packages and
   images are rebuilt with stable version strings, not renamed RC binaries.
6. Review the stabilization PR back to main. Use a **merge commit** so that the
   next release descends from the stable tag. If Actions cannot open PRs,
   open it manually using the warning link. Delete the branch after merging.
   Review the separate GitOps PR before deployment. Nothing auto-merges.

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

Use the existing signing secrets for native releases. For deployment proposals,
configure `PACKMESH_GITOPS_APP_ID` (Actions variable) and
`PACKMESH_GITOPS_PRIVATE_KEY` (Actions secret) for a dedicated GitHub App
installed only on `padawarmik/argoRepo` with Contents and Pull requests write.
Without the variable the workflow warns and skips the deployment proposal.
Never pass the signing key or App key to pull request builds.

Never move a tag. If dispatch fails, approve the same tag and SHA again while
its branch is unchanged. For a failed distribution retry failed jobs in that
run; inspect partial uploads first. If code needs changes, cut a new candidate.
