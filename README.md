# Sync Markdown to BookStack Action

[![gh-commit-badge][gh-commit-badge]][gh-commit]
[![gh-contributors-badge][gh-contributors-badge]][gh-contributors]
[![gh-stars-badge][gh-stars-badge]][gh-stars]

A GitHub Action that publishes Markdown files from a repository to [BookStack](https://www.bookstackapp.com). The repository stays the source of truth: every run creates and updates pages and chapters to match the files, keeps pages across renames and moves, and reports what changed.

## Quick start

1. In BookStack, create a role that may access the system API, view the destination book, and create and update pages, chapters, images and attachments in it. With `delete-orphans`, it also needs permission to delete them. Create a user with that role and an API token for the user.
2. In the GitHub repository, add the variable `BOOKSTACK_URL` and the secrets `BOOKSTACK_TOKEN_ID` and `BOOKSTACK_TOKEN_SECRET`.
3. Open the destination book in BookStack and copy its slug from the URL. For `https://docs.example.com/books/handbook`, the slug is `handbook`.
4. Add this workflow and replace `handbook` with the slug of your book. If the book already has pages, add `dry-run: "true"` for the first run, because the action takes over pages with the same name and replaces their content.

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
            - uses: lazybytez/sync-markdown-bookstack-action@v2
              with:
                  url: ${{ vars.BOOKSTACK_URL }}
                  token-id: ${{ secrets.BOOKSTACK_TOKEN_ID }}
                  token-secret: ${{ secrets.BOOKSTACK_TOKEN_SECRET }}
                  config: |
                      targets:
                          - path: docs
                            book-slug: handbook
```

## How files map to BookStack

| Repository | BookStack |
| --- | --- |
| Target directory with a book | The book. Files directly in the directory become pages at the book level. |
| First-level directory of a book target | A chapter. All Markdown files below it, however deep, become pages in it. |
| Target with a chapter | The chapter. All files of the target become pages in it. |
| Markdown file | A page. The title comes from the frontmatter, the first H1 or the file name. |
| Numeric prefix like `02-setup.md` | The sort priority `2`. The prefix is left out of the title. |
| `chapter.yaml` in a chapter directory | Name, description, priority and tags of the chapter. |
| Relative link to a synced file or directory | A link to its page, chapter or book. Links to other files go to GitHub. |
| Image linked with a relative path | An image in the gallery of the page. |
| Linked file that matches `attachments` | An attachment of the page. |
| Mermaid code block, with `mermaid: true` | An image of the diagram. |

The configuration can be inline in the `config` input as above, or in a `bookstack.yaml` file in the repository root. See the [configuration reference](docs/configuration.md) for all keys.

## Inputs

| Input | Required | Default | Description |
| --- | --- | --- | --- |
| `url` | Yes | | Base URL of the BookStack installation. |
| `token-id` | Yes | | BookStack API token ID. |
| `token-secret` | Yes | | BookStack API token secret. |
| `config` | No | | Inline YAML configuration. Cannot be combined with `config-file`. |
| `config-file` | No | `bookstack.yaml` when both config inputs are omitted | Repository path to a YAML configuration file. |
| `delete-orphans` | No | `false` | Delete tracked pages whose sources no longer exist, tracked chapters that are empty afterwards, and uploads that a page no longer links. |
| `dry-run` | No | `false` | Report the planned changes without writing to BookStack. |

## Outputs

Give the step an `id`, such as `bookstack`, to read the counts in later steps, for example `${{ steps.bookstack.outputs.updated }}`. In a dry run, the counts are the planned operations. Images and attachments appear in the log but are not counted.

| Output | Count |
| --- | --- |
| `created` | New pages and chapters. |
| `updated` | Tracked pages and chapters that changed. |
| `adopted` | Existing pages and chapters that received tracking tags. |
| `deleted` | Orphaned pages and chapters sent to the recycle bin. |
| `skipped` | Unchanged pages and chapters. |
| `failed` | Pages, chapters and targets that failed. |
| `total` | Sum of the six item counts. |

The log lists every item with an emoji for its status and ends with the totals. The job summary shows the counts per target, the failures and, in a dry run, the planned changes. A failed page, chapter or target does not stop the others. The step fails at the end and lists every failed item.

## Versions

`@v2` points to the latest 2.x release, so a workflow gets fixes and new features without breaking changes. To review every update yourself, pin an exact release such as `@v2.1.0`, or a full commit SHA with the version in a comment. Renovate and Dependabot keep both up to date.

Version 1 gets no further releases. [Migrating from v1](docs/migrating-from-v1.md) shows how to switch.

## Documentation

| Guide | Read it to |
| --- | --- |
| [Configuration](docs/configuration.md) | Set up targets, chapters and page frontmatter. |
| [Workflows](docs/workflows.md) | Preview changes in pull requests, render Mermaid diagrams, use the outputs and enable cleanup. |
| [Sync behavior](docs/sync-behavior.md) | Understand tracking, adoption of existing pages, links, uploads, cleanup and limitations. |
| [Troubleshooting](docs/troubleshooting.md) | Fix a failed run by its error message. |
| [Migrating from v1](docs/migrating-from-v1.md) | Replace a version 1 step. |

## Development

Install Docker and [Task](https://taskfile.dev), then run the checks in the Node 24 container.

```shell
task install
task lint
task bundle
task test
```

Run `task bundle` before pushing code or dependency changes and commit both `dist/index.js` and `dist/licenses.txt`. Renovate PRs get their rebuilt distribution automatically when it changes.

See [How to Contribute][gh-contribute] for the contribution process. Maintainers release new versions as described in [RELEASING.md](RELEASING.md).

[License][gh-license] · [Security policy](SECURITY.md) · [Code of conduct][gh-codeofconduct] · [Issues][gh-issues] · [Pull requests][gh-pulls]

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
