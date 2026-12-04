# Sync Markdown to BookStack Action

[![gh-commit-badge][gh-commit-badge]][gh-commit]
[![gh-contributors-badge][gh-contributors-badge]][gh-contributors]
[![gh-stars-badge][gh-stars-badge]][gh-stars]

Publish Markdown from your repository to BookStack. One action step can sync several directories into books and chapters, keep pages across title changes and moves, and report what changed.

> [!NOTE]
> Version 2 is in beta on `main` and not released yet. To try it, use `lazybytez/sync-markdown-bookstack-action@main`. For the stable version 1, use `@v1.0.0` and the README of that tag.

## Quick start

Create a BookStack API token for a user whose role may access the system API and create and update pages and chapters in the destination book. With `delete-orphans`, the role also needs permission to delete them. Set the repository variable `BOOKSTACK_URL` and the secrets `BOOKSTACK_TOKEN_ID` and `BOOKSTACK_TOKEN_SECRET`, and replace `12` with the ID of an existing book.

```yaml
name: Publish documentation
on:
    push:
        branches: [main]

permissions:
    contents: read

jobs:
    publish:
        runs-on: ubuntu-latest
        steps:
            - uses: actions/checkout@v7
            - uses: lazybytez/sync-markdown-bookstack-action@v2.0.0
              with:
                  url: ${{ vars.BOOKSTACK_URL }}
                  token-id: ${{ secrets.BOOKSTACK_TOKEN_ID }}
                  token-secret: ${{ secrets.BOOKSTACK_TOKEN_SECRET }}
                  config: |
                      targets:
                          - path: docs
                            book-id: 12
```

Every Markdown file in `docs` becomes a page in book 12, and each first-level directory becomes a chapter.

## Configuration

Put the YAML configuration into the `config` input as shown above, or save it as `bookstack.yaml` in the repository root. The following file syncs most of `docs` to book 12 and sends `docs/decisions` to book 34.

```yaml
targets:
    - path: docs
      book-id: 12
      exclude:
          - "**/README.md"
    - path: docs/decisions
      book-id: 34
```

Without `config` and `config-file`, the action loads `bookstack.yaml`. To use another file, set `config-file`.

```yaml
- uses: lazybytez/sync-markdown-bookstack-action@v2.0.0
  with:
      url: ${{ vars.BOOKSTACK_URL }}
      token-id: ${{ secrets.BOOKSTACK_TOKEN_ID }}
      token-secret: ${{ secrets.BOOKSTACK_TOKEN_SECRET }}
      config-file: .github/bookstack.yaml
```

| Key | Meaning |
| --- | --- |
| `targets` | Required list of targets. |
| `repo-tag` | Optional value that marks the pages of this repository. Defaults to the repository name, such as `owner/repository`. `false` disables it and orphan cleanup. |

Each target takes these keys.

| Key | Meaning |
| --- | --- |
| `path` | Required repository-relative directory or file. Each path may appear only once. |
| `book-id` | ID of the destination book. Set exactly one of `book-id` and `chapter-id`. |
| `chapter-id` | ID of the destination chapter. All files of the target go into this chapter. |
| `include` | Globs of the files to sync in a directory target. Defaults to `["**/*.md"]`. |
| `exclude` | Globs of the files to leave out. Defaults to none. |

The [configuration guide](docs/configuration.md) explains how targets share files, how directories become chapters, and the frontmatter that pages can use.

## How the sync works

The action marks every page and chapter it writes with tracking tags. With them, it finds a page again after its file was renamed or its title changed, skips unchanged pages, and leaves content of other repositories alone. On the first run, it takes over pages that version 1 created by matching their names.

With `delete-orphans`, the action deletes the pages and chapters whose files or directories were removed. `dry-run` shows every planned change without writing anything. The [sync behavior guide](docs/sync-behavior.md) covers tracking, cleanup and the limitations in detail.

## Inputs

| Input | Required | Default | Description |
| --- | --- | --- | --- |
| `url` | Yes | | Base URL of the BookStack installation. |
| `token-id` | Yes | | BookStack API token ID. |
| `token-secret` | Yes | | BookStack API token secret. |
| `config` | No | | Inline YAML configuration. Cannot be combined with `config-file`. |
| `config-file` | No | `bookstack.yaml` when both config inputs are omitted | Repository path to a YAML configuration file. |
| `delete-orphans` | No | `false` | Delete tracked pages whose sources no longer exist, and tracked chapters that are empty afterwards. |
| `dry-run` | No | `false` | Report the planned changes without writing to BookStack. |

## Outputs and results

Give the action step an `id`, such as `bookstack`, to use the counts in later steps, for example `${{ steps.bookstack.outputs.updated }}`. In a dry run, the counts are the planned operations.

| Output | Count |
| --- | --- |
| `created` | New pages and chapters. |
| `updated` | Tracked pages and chapters that changed. |
| `adopted` | Existing pages and chapters that received tracking tags. |
| `deleted` | Orphaned pages and chapters sent to the recycle bin. |
| `skipped` | Unchanged pages and chapters. |
| `failed` | Pages, chapters and targets that failed. |
| `total` | Sum of the six item counts. |

The log groups the operations by target and marks failures as annotations on their source files. The job summary shows a table of the counts per target, the failures and, in a dry run, the planned changes.

When a page, chapter or target fails, the action still syncs everything else. At the end it fails the step and lists every failed item.

## Documentation

- [Configuration](docs/configuration.md) explains targets, chapters and page frontmatter.
- [Sync behavior](docs/sync-behavior.md) explains tracking, cleanup, dry runs and limitations.
- [Migrating from v1](docs/migrating-from-v1.md) shows how to replace a version 1 step.

## Development

Install Docker and Task, then run the checks in the Node 24 container.

```shell
task install
task lint
task bundle
task test
```

Run `task bundle` before pushing code or dependency changes and commit both `dist/index.js` and `dist/licenses.txt`. Renovate PRs get their rebuilt distribution automatically when it changes.

See [How to Contribute][gh-contribute] for the contribution process.

[License][gh-license] · [Code of conduct][gh-codeofconduct] · [Issues][gh-issues] · [Pull requests][gh-pulls]

[gh-commit-badge]: https://img.shields.io/github/last-commit/lazybytez/sync-markdown-bookstack-action?style=for-the-badge&colorA=302D41&colorB=cba6f7
[gh-commit]: https://github.com/lazybytez/sync-markdown-bookstack-action/commits/main
[gh-contributors-badge]: https://img.shields.io/github/contributors/lazybytez/sync-markdown-bookstack-action?style=for-the-badge&colorA=302D41&colorB=89dceb
[gh-contributors]: https://github.com/lazybytez/sync-markdown-bookstack-action/graphs/contributors
[gh-stars-badge]: https://img.shields.io/github/stars/lazybytez/sync-markdown-bookstack-action?style=for-the-badge&colorA=302D41&colorB=cba6f7
[gh-stars]: https://github.com/lazybytez/sync-markdown-bookstack-action/stargazers
[gh-contribute]: https://github.com/lazybytez/.github/blob/main/docs/CONTRIBUTING.md
[gh-license]: https://github.com/lazybytez/sync-markdown-bookstack-action/blob/main/LICENSE
[gh-codeofconduct]: https://github.com/lazybytez/.github/blob/main/docs/CODE_OF_CONDUCT.md
[gh-issues]: https://github.com/lazybytez/sync-markdown-bookstack-action/issues
[gh-pulls]: https://github.com/lazybytez/sync-markdown-bookstack-action/pulls
