# Releasing

This guide is for maintainers. It describes how a new version of the action is released.

## Versions

Versions follow semantic versioning.

| Change | Version |
| --- | --- |
| Inputs, configuration or behavior change in a way that existing setups must adapt to | Major, such as `3.0.0` |
| New features that keep existing setups working | Minor, such as `2.1.0` |
| Fixes only | Patch, such as `2.0.1` |

Every release gets an exact tag such as `v2.1.0`. The major tag such as `v2` moves to the latest release of that major version, so workflows that use `@v2` get it automatically. Only the latest major version is supported, see the [security policy](SECURITY.md).

## Before the release

1. Merge all pull requests of the milestone, except the release pull request.
2. Open the release pull request. It sets the new version in `package.json` and in the two `version` fields at the top of `package-lock.json`, and updates the README if needed. Run `task bundle` and commit `dist/` if it changed.
3. Merge the release pull request last. Do not use the **Update branch** button of GitHub on any pull request, because it rewrites the commits without signatures.

## Test the merged code

Run a real workflow against the merge commit before tagging it. Use the full commit SHA, because the tag does not exist yet.

```yaml
- uses: lazybytez/sync-markdown-bookstack-action@<merge commit SHA>
  with:
      url: ${{ vars.BOOKSTACK_URL }}
      token-id: ${{ secrets.BOOKSTACK_TOKEN_ID }}
      token-secret: ${{ secrets.BOOKSTACK_TOKEN_SECRET }}
      dry-run: "true"
```

Check the log and the job summary. Then run it once without `dry-run` against a test book.

## Tag the release

Tag the merge commit of the release pull request with signed tags. After the pull, `main` must still point to it. The example releases `2.1.0`.

```shell
git switch main
git pull
git tag -s v2.1.0 -m "v2.1.0"
git tag -s -f v2 -m "v2.1.0"
git push origin v2.1.0
git push --force origin v2
```

For the first release of a new major version, the major tag does not exist yet. Create it without `-f` and push it without `--force`.

## Publish the release

1. Create a GitHub release from the existing tag, such as `v2.1.0`.
2. Write the release notes. List new features, fixes and, for a major version, every breaking change with a link to the migration guide.
3. Close the milestone and its roadmap issue with a link to the release.
