# Releasing

A release is a version merged to `main`. The pull request that changes `version` in `package.json` is the
release: merging it tags the version and publishes it, and every server on `stable` is offered it within a day.

## Releasing a change

In the pull request:

1. Raise `version` in `package.json`: the minor version for a feature (0.3.0 → 0.4.0), the patch version for a
   fix (0.4.0 → 0.4.1).
2. Add `docs/releases/<version>.md`: what changed, for the people who run the app. The update screen shows it to
   admins before they update, and it opens the GitHub release. Write plain text: backticks show as they are.

CI's release check fails the pull request if the version is already tagged, isn't higher than the latest
release, or has no notes. A pre-release such as `0.4.0-rc.1` may go without notes.

When it merges, `.github/workflows/tag.yml` sees the new version, tags the merge commit `v<version>`, and starts
`release.yml` on the tag. That builds the images (`0.4.0`, `0.4`, `stable`, `latest`, and the same with
`-updater`) and makes the GitHub release.

## Not releasing yet

A pull request that leaves the version alone only builds the `edge` image when it merges. CI warns when such a
pull request changes the app, so a release isn't forgotten by accident. To release several merged changes
together, open one pull request that raises the version and writes notes covering all of them.

## When something goes wrong

- **The tag workflow failed**, or was skipped: run it by hand from the Actions tab (tag → Run workflow, on `main`).
  It tags the current version of `main` if that version has no tag yet.
- **The release workflow failed after tagging**: fix it, then run `release` by hand on the tag (Run workflow,
  then pick the tag `v<version>`). It runs as if the tag had just been pushed.
- **A release is broken**: release a fix as the next patch version. Servers that updated from the app can
  use Go back on the update screen meanwhile. Don't move or reuse a published tag: servers may already run it.

Tags can still be pushed by hand (`git tag -a v0.4.0 -m "openartifactd 0.4.0" && git push origin v0.4.0`), and
start `release.yml` as before.

Why a dispatch: GitHub doesn't start workflows for a tag that a workflow pushed with its own token, so
`tag.yml` starts `release.yml` itself, which that token is allowed to do. No personal token is needed.
