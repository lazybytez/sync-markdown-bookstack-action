# Sync Markdown to BookStack Action

[![gh-commit-badge][gh-commit-badge]][gh-commit]
[![gh-contributors-badge][gh-contributors-badge]][gh-contributors]
[![gh-stars-badge][gh-stars-badge]][gh-stars]

Publish Markdown from your repository to BookStack. One action step can sync several books or chapters, preserve pages across title changes, and report what changed.

## Quick start

Create a BookStack API token with access to the destination book and permission to create and update its pages and chapters. Set the repository variable `BOOKSTACK_URL` and the secrets `BOOKSTACK_TOKEN_ID` and `BOOKSTACK_TOKEN_SECRET`. Replace `12` with the ID of an existing book.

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

## Configuration

Put YAML in the `config` input as shown above, or save it as `bookstack.yaml` in the repository root. The following file syncs most of `docs` to book 12 and sends `docs/decisions` to book 34.

```yaml
targets:
    - path: docs
      book-id: 12
      exclude:
          - "**/README.md"
    - path: docs/decisions
      book-id: 34
```

Omit `config` and `config-file` to load this default file. To use another repository file, specify `config-file` in the step.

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
| `targets` | Required list of targets. Each target has a unique repository-relative `path` and exactly one positive integer `book-id` or `chapter-id`. A path can be a directory or a single file. |
| `include` | Optional list of globs for a directory target. Defaults to `["**/*.md"]`. |
| `exclude` | Optional list of globs for a directory target. Defaults to an empty list. |
| `repo-tag` | Optional top-level repository tracking value. Defaults to the GitHub repository name, such as `owner/repository`. Use a string to override it or `false` to omit the tag and disable orphan cleanup. |

Globs are relative to the target directory and also match hidden files and directories. When a target is the repository root, exclude directories such as `node_modules`. A single-file target always syncs its file and does not accept `include` or `exclude`.

The most specific path owns each file. A nested target's exclusions keep those files out of its parent target as well. Unknown configuration keys are errors. A target whose path is missing or outside the workspace fails on its own, and the other targets still sync.

### Chapters

A book target sends direct files to the book level and groups deeper files under their first-level directory. Each first-level directory with at least one selected page becomes a chapter, unless it is itself a separate target. A chapter target sends all its files to the specified chapter regardless of directory depth.

Add a `chapter.yaml` file to a first-level directory to override its metadata. All fields are optional.

```yaml
name: Operations
description: Deploying and running the service
priority: 2
tags:
    - internal
```

Without overrides, `02-operations` becomes **Operations** with priority `2`. Lower priority values sort earlier.

### Page frontmatter

Place optional YAML frontmatter at the top of a Markdown file.

```markdown
---
id: getting-started
title: Getting started
priority: 1
tags:
    - name: audience
      value: developers
    - reviewed
---

Install the dependencies first.
```

| Field | Meaning |
| --- | --- |
| `id` | Stable page identifier, a string or an integer. Use a value that is unique across the repository for a page likely to move or be renamed. |
| `title` | Display title. The action otherwise uses the first H1, then the filename. A heading used as the title is taken out of the page body. |
| `priority` | Integer sort order. With no override, `01-intro.md` becomes **Intro** with priority `1` and `adr-007-caching.md` defaults to priority `7`. Any numeric prefix counts, so `2024-roadmap.md` becomes **Roadmap** with priority `2024`. Files without a numeric prefix default to `0`. |
| `tags` | A list of tag names or objects with a `name` and a `value`. Numbers and booleans in `value` are stored as text. Omit the field for an empty list. |

## Tracking and migration behavior

The action uses `sync-source` for the repository-relative file or directory path, `sync-hash` to skip unchanged content, and `sync-repo` to identify the repository. Pages with a frontmatter ID also get `sync-id`, and pages with uploaded images get one `sync-asset` tag per image, plus a `sync-asset-pending` tag while an upload is in progress. These names are reserved.

On the first v2 run, a unique page with the same name and without tracking tags in the target book is adopted. This preserves the page history and links for content originally created by v1. Multiple eligible matches fail the file and report the page IDs.

Content tracked by another repository is never changed. If such a page has the same source path, the action reports a warning and creates a page of its own, so several repositories can sync into one book.

A stable `id` preserves a page when its file moves or is renamed within the same book, including moves between chapters. The source path is updated on the page. Adding an `id` to a file that was synced before keeps its existing page.

## Images

Images linked with a relative path, such as `![Setup](img/setup.png)`, are uploaded to the image gallery of their page, and the link is replaced with the URL of the upload. The action supports JPEG, PNG, GIF, WebP and AVIF files up to 50000 KiB inside the repository, and the file content must match its extension. Images with an absolute URL and other formats stay as written.

An unchanged image is not uploaded again, and a changed image replaces its previous upload under the same gallery ID. Before sending image bytes, the action records the upload on the page, so an interrupted run picks up the same upload instead of leaving a copy. With `delete-orphans`, uploads the page no longer uses are deleted. Images uploaded by hand are never deleted. BookStack does not report whether another page shows an image, so do not link an uploaded image from other pages.

## Cleanup and dry runs

- Set `delete-orphans: "true"` to delete tracked pages from this repository whose source files are gone. For book targets, a tracked chapter whose directory is gone is deleted once it contains no pages. BookStack keeps deleted items in its recycle bin, where they can be restored.
- An existing file excluded by a glob keeps its page. Cleanup is skipped for a target in which anything failed, and when repository tracking is disabled.
- Pages and chapters without tracking tags or with the tags of another repository are never deleted. A tracked chapter that still contains other pages is kept, and the action warns about them. Books are never deleted.
- The BookStack API only shows pages that the token's user can see. A chapter that looks empty to the action can still contain pages hidden from that user, and they go to the recycle bin together with the chapter.
- Set `dry-run: "true"` to report planned creates, updates, adoptions, and deletions without writing to BookStack. Combine it with `delete-orphans` to preview cleanup.

## Inputs

| Input | Required | Default | Description |
| --- | --- | --- | --- |
| `url` | Yes | | Base URL of the BookStack installation. |
| `token-id` | Yes | | BookStack API token ID. |
| `token-secret` | Yes | | BookStack API token secret. |
| `config` | No | | Inline YAML. Mutually exclusive with `config-file`. |
| `config-file` | No | `bookstack.yaml` when both config inputs are omitted | Repository path to a YAML file. |
| `delete-orphans` | No | `false` | Delete tracked pages whose sources no longer exist, and tracked chapters that are empty afterwards. |
| `dry-run` | No | `false` | Report the plan without writing to BookStack. |

## Outputs

Give the action step an `id`, such as `bookstack`, to use these counts in later steps, for example `${{ steps.bookstack.outputs.updated }}`. In dry runs, the counts reflect planned operations. The action also writes a per-target job summary.

| Output | Count |
| --- | --- |
| `created` | New pages and chapters. |
| `updated` | Previously tracked pages and chapters that changed. |
| `adopted` | Existing pages and chapters that received tracking tags. |
| `deleted` | Orphaned pages and chapters sent to the recycle bin. |
| `skipped` | Unchanged pages and chapters. |
| `failed` | Pages, chapters and targets that failed. |
| `total` | Sum of the six item counts. |

## Migrating from v1

Keep the connection inputs. Replace the v1 inputs `book-id`, `chapter-id` and `path` with entries in `targets`. Here is a v1 step that syncs a directory into a book.

```yaml
- uses: lazybytez/sync-markdown-bookstack-action@v1
  with:
      url: ${{ vars.BOOKSTACK_URL }}
      token-id: ${{ secrets.BOOKSTACK_TOKEN_ID }}
      token-secret: ${{ secrets.BOOKSTACK_TOKEN_SECRET }}
      book-id: 12
      path: "docs/**/*.md"
```

The v2 step expresses that selection as a directory plus an include glob. To migrate a v1 chapter step, use `chapter-id` in the target entry in place of `book-id`.

```yaml
- uses: lazybytez/sync-markdown-bookstack-action@v2.0.0
  with:
      url: ${{ vars.BOOKSTACK_URL }}
      token-id: ${{ secrets.BOOKSTACK_TOKEN_ID }}
      token-secret: ${{ secrets.BOOKSTACK_TOKEN_SECRET }}
      config: |
          targets:
              - path: docs
                book-id: 12
                include:
                    - "**/*.md"
```

Preview the first run with `dry-run` to see what will be adopted or reorganized. A book target uses first-level chapters. To keep all matching pages in one existing chapter, configure that chapter ID instead.

## Limitations

- Moving a file without an `id` creates a new page. Moving a file to another book always creates a new page there.
- Renaming a directory creates a new chapter. BookStack supports a single level of chapters, and destination books must already exist.
- Sync replaces manual tags on managed pages and chapters with the configured tags and the action's tracking tags.
- Sync runs from repository to BookStack. Changes made in BookStack do not update the source files.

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
