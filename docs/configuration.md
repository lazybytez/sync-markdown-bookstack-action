# Configuration

The configuration is YAML, either in the `config` input or in a file in the repository. By default the action reads `bookstack.yaml` from the repository root. Unknown keys are errors, so a typo does not go unnoticed.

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

## Targets

A target maps a repository path to a book or a chapter. The path is relative to the repository root and may be a directory or a single file. Each target needs exactly one of `book-id` and `chapter-id`, and the book or chapter must already exist.

In a directory target, `include` selects the files to sync and `exclude` leaves files out. Both take globs relative to the target directory. `include` defaults to `["**/*.md"]` and `exclude` to none. Globs also match hidden files and directories, so exclude directories such as `node_modules` when a target is the repository root. A single-file target always syncs its file and does not accept `include` or `exclude`.

Targets may be nested. The most specific path owns each file, so `docs/decisions` in the example above is synced only to book 34. The exclusions of a nested target also keep its files out of the parent target.

A target fails on its own when its path is missing, resolves outside the repository, or resolves to the same path as another target. The other targets still sync.

## Chapters

A book target puts the files directly in its directory at the book level. Every first-level directory with at least one selected file becomes a chapter, and all files below it go into that chapter, however deep they are. BookStack has only one level of chapters. A first-level directory that is a target of its own does not become a chapter.

A chapter target puts all its files into the configured chapter, regardless of their directory.

Without further configuration, a directory such as `02-operations` becomes the chapter **Operations** with priority `2`. Lower priorities sort earlier. To set the metadata yourself, add a `chapter.yaml` file to the directory. All fields are optional.

```yaml
name: Operations
description: Deploying and running the service
priority: 2
tags:
    - internal
```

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
| `title` | Page title. Without it, the action uses the first top-level H1 and removes it from the page body. Without such a heading, it uses the file name. |
| `priority` | Integer sort order. Lower values sort earlier. |
| `tags` | Tag names, or objects with a `name` and a `value`. Numbers and booleans are stored as text. |

The title of a heading is its plain text, so `# The *quick* fox` becomes **The quick fox**.

Without a `priority`, a numeric prefix of the file name sets it. A title taken from the file name leaves the prefix out, so `01-intro.md` becomes **Intro** with priority `1`, `adr-007-caching.md` becomes **Caching** with priority `7`, and `2024-roadmap.md` becomes **Roadmap** with priority `2024`. Files without a prefix get priority `0`.

Frontmatter that is opened but not closed with `---` fails the file. The tag names `sync-source`, `sync-hash`, `sync-repo` and `sync-id` are reserved for tracking and cannot be used.
