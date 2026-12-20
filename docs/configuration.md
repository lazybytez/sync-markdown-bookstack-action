# Configuration

This is the reference for the sync configuration, `chapter.yaml` and the page frontmatter.

## Where the configuration lives

The configuration is YAML. The action reads it from the first of these sources.

1. The `config` input, for a configuration inside the workflow.
2. The file named in the `config-file` input, relative to the repository root.
3. `bookstack.yaml` in the repository root.

Setting both `config` and `config-file` is an error. Unknown keys are errors as well, so a typo does not go unnoticed.

The following file syncs most of `docs` to book 12, sends `docs/decisions` to book 34 and puts the changelog into chapter 56.

```yaml
repo-tag: lazybytez/handbook
targets:
    - path: docs
      book-id: 12
      exclude:
          - "**/README.md"
    - path: docs/decisions
      book-id: 34
    - path: CHANGELOG.md
      chapter-id: 56
```

The same configuration can be passed inline. The `|` keeps it as one multi-line string.

```yaml
- uses: lazybytez/sync-markdown-bookstack-action@v2
  with:
      url: ${{ vars.BOOKSTACK_URL }}
      token-id: ${{ secrets.BOOKSTACK_TOKEN_ID }}
      token-secret: ${{ secrets.BOOKSTACK_TOKEN_SECRET }}
      config: |
          targets:
              - path: docs
                book-id: 12
              - path: docs/decisions
                book-id: 34
```

| Key | Required | Meaning |
| --- | --- | --- |
| `targets` | Yes | Non-empty list of targets. |
| `repo-tag` | No | Value that marks the pages of this repository. Defaults to the repository name, such as `owner/repository`. `false` disables the marker and orphan cleanup. Set it explicitly if the repository may be renamed or moved, because a new value creates a second copy of every page. See [several repositories in one book](sync-behavior.md#several-repositories-in-one-book). |

## Targets

A target maps a repository path to a book or a chapter.

| Key | Required | Meaning |
| --- | --- | --- |
| `path` | Yes | Directory or Markdown file, relative to the repository root. Each path may appear only once. |
| `book-id` | One of the two | ID of an existing book. |
| `chapter-id` | One of the two | ID of an existing chapter. All files of the target go into it. |
| `include` | No | Globs of the files to sync, relative to the target directory. Defaults to `["**/*.md"]`. |
| `exclude` | No | Globs of the files to leave out. Defaults to none. |

Each target needs exactly one of `book-id` and `chapter-id`, and the book or chapter must already exist. IDs are positive integers.

In a directory target, `include` selects the files to sync and `exclude` leaves files out. Both take globs relative to the target directory. `include` defaults to `["**/*.md"]` and `exclude` to none. Globs also match hidden files and directories, so exclude directories such as `node_modules` with `"**/node_modules/**"` when a target is the repository root. Files in `.git` are never synced. A symlink is followed only when the file it points to is selected by the same target. A single-file target always syncs its file and does not accept `include` or `exclude`.

Targets may be nested. The most specific path owns each file, so `docs/decisions` in the example above is synced only to book 34. The exclusions of a nested target also keep its files out of the parent target.

A target fails on its own when its path is missing, resolves outside the repository, or resolves to the same path as another target. The other targets still sync.

## Chapters

A book target puts the files directly in its directory at the book level. Every first-level directory with at least one selected file becomes a chapter, and all files below it go into that chapter, however deep they are. BookStack has only one level of chapters. A first-level directory that is a target of its own does not become a chapter.

A chapter target puts all its files into the configured chapter, regardless of their directory.

Without further configuration, a directory such as `02-operations` becomes the chapter **Operations** with priority `2`, following the [names and priorities from file names](#names-and-priorities-from-file-names). Lower priorities sort earlier. To set the metadata yourself, add a `chapter.yaml` file to the directory. All fields are optional.

```yaml
name: Operations
description: Deploying and running the service
priority: 2
tags:
    - internal
```

| Field | Meaning |
| --- | --- |
| `name` | Chapter name. Defaults to the directory name, cleaned up as described in [names and priorities from file names](#names-and-priorities-from-file-names). |
| `description` | Plain text description. Defaults to empty. |
| `priority` | Integer sort order. Defaults to the number at the start of the directory name, or `0`. |
| `tags` | Tags in the same format as in the [page frontmatter](#page-frontmatter). |

`chapter.yaml` must be a regular file inside its directory. A symlink that points outside the directory fails the chapter.

## Page frontmatter

A Markdown file may start with YAML frontmatter between two `---` lines.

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
| `id` | Stable page identifier, a string or an integer. With an `id`, the page survives moves and renames within the book. Two files with the same `id` both fail. |
| `title` | Page title. Without it, the action uses the first top-level H1 and removes it from the page body. Without such a heading, it derives the title from the file name. |
| `priority` | Integer sort order. Lower values sort earlier. Defaults to the number at the start of the file name, or `0`. |
| `tags` | Tag names, or objects with a `name` and a `value`. Numbers and booleans are stored as text. |

The title of a heading is its plain text, so `# The *quick* fox` becomes **The quick fox**.

### Names and priorities from file names

Without a `priority` in the frontmatter, the file name sets it. The name must start with a number, followed by `-`, `_`, `.` or a space. That number becomes the priority. A title taken from the file name leaves this prefix out, turns `-` and `_` into spaces and starts with a capital letter. A file name without such a prefix gives priority `0`.

There is one exception for architecture decision records. The prefix may start with `adr` and one of the same separators before the number, in upper or lower case. No other word is recognized before the number.

| File name | Title | Priority |
| --- | --- | --- |
| `01-intro.md` | Intro | `1` |
| `2024-roadmap.md` | Roadmap | `2024` |
| `adr-007-caching.md` | Caching | `7` |
| `ADR_12 storage.md` | Storage | `12` |
| `rfc-001-api.md` | Rfc 001 api | `0` |
| `user_guide.md` | User guide | `0` |

To keep a number in the title, set it in the frontmatter, such as `title: "ADR 7: Caching"`. The priority still comes from the file name. Chapter directories follow the same rules, so `02-operations` becomes the chapter **Operations** with priority `2`.

Other frontmatter keys, such as `description` or `sidebar_position` from other documentation tools, fail the file, so a typo does not go unnoticed. Frontmatter that is opened but not closed with `---` fails the file as well. The tag names `sync-source`, `sync-hash`, `sync-repo` and `sync-id` are reserved for tracking and cannot be used. Tag names and values, the `id` and the repository path of a file can have at most 191 characters, because BookStack cuts longer tag values.
