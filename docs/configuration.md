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
| `attachments` | No | Globs of the files that are uploaded as attachments when a page links them, relative to the repository root. See [images and attachments](#images-and-attachments). |
| `mermaid` | No | `true` renders Mermaid diagrams as images with Chrome. Defaults to `false`, which keeps them as code blocks. See [Mermaid diagrams](#mermaid-diagrams). |
| `kroki-url` | No | URL of a Kroki server that renders the diagrams instead of Chrome. See [render with Kroki](#render-with-kroki). |
| `repo-tag` | No | Value that marks the pages of this repository. Defaults to the repository name, such as `owner/repository`. `false` disables the marker and orphan cleanup. Set it explicitly if the repository may be renamed or moved, because a new value creates a second copy of every page. See [several repositories in one book](sync-behavior.md#several-repositories-in-one-book). |

## Targets

A target maps a repository path to a book or a chapter.

| Key | Required | Meaning |
| --- | --- | --- |
| `path` | Yes | Directory or Markdown file, relative to the repository root. Each path may appear only once. |
| `book-id` or `book-slug` | For a book | The book to sync into, see [destination](#destination). |
| `chapter-id` or `chapter-slug` | For a chapter | The chapter to sync into. All files of the target go into it. |
| `include` | No | Globs of the files to sync, relative to the target directory. Defaults to `["**/*.md"]`. |
| `exclude` | No | Globs of the files to leave out. Defaults to none. |

A target fails on its own when its path is missing, resolves outside the repository, or resolves to the same path as another target. The other targets still sync.

### Destination

A target syncs into an existing book or chapter. Name it by its ID or by its slug.

| Destination | Keys |
| --- | --- |
| Book | `book-id` or `book-slug` |
| Chapter | `chapter-id`, or `chapter-slug` together with `book-id` or `book-slug` |

The slug is the name of a book or chapter as it appears in its URL. For `https://docs.example.com/books/handbook/chapter/operations`, the book slug is `handbook` and the chapter slug is `operations`. A chapter slug is only unique within its book, so it always needs the book as well.

```yaml
targets:
    - path: docs
      book-slug: handbook
    - path: ops
      book-slug: handbook
      chapter-slug: operations
```

Renaming a book or chapter in BookStack changes its slug, and a target with the old slug then fails until the configuration is updated. IDs never change. To find an ID, open the book or chapter in the BookStack API, for example under `/api/books`. IDs are positive integers.

### Files

In a directory target, `include` selects the files to sync and `exclude` leaves files out. The following rules apply.

- Globs also match hidden files and directories. When a target is the repository root, exclude directories such as `node_modules` with `"**/node_modules/**"`.
- Files in `.git` are never synced.
- A symlink is followed only when the file it points to is selected by the same target.
- A single-file target always syncs its file and does not accept `include` or `exclude`.

Targets may be nested. The most specific path owns each file, so `docs/decisions` in the [first example](#where-the-configuration-lives) is synced only to book 34. The exclusions of a nested target also keep its files out of the parent target.

## Chapters

A book target puts the files directly in its directory at the book level. Every first-level directory with at least one selected file becomes a chapter, and all files below it go into that chapter, however deep they are. BookStack has only one level of chapters. A first-level directory that is a target of its own does not become a chapter.

A chapter target puts all its files into the configured chapter, regardless of their directory.

Without further configuration, a directory such as `02-operations` becomes the chapter **Operations** with priority `2`, as described in [numbers in file and directory names](#numbers-in-file-and-directory-names). Lower priorities sort earlier. To set the metadata yourself, add a `chapter.yaml` file to the directory. All fields are optional.

```yaml
name: Operations
description: Deploying and running the service
priority: 2
tags:
    - internal
```

| Field | Meaning |
| --- | --- |
| `name` | Chapter name. Defaults to the directory name, without its number, as described in [numbers in file and directory names](#numbers-in-file-and-directory-names). |
| `description` | Plain text description. Defaults to empty. |
| `priority` | Integer sort order. Defaults to the number at the start of the directory name, or `0`. |
| `tags` | Tags in the same format as in the [page frontmatter](#page-frontmatter). |

`chapter.yaml` must be a regular file inside its directory. A symlink that points outside the directory fails the chapter.

## Pages

Every selected Markdown file becomes one page. Its title and its position in the book or chapter are set as follows.

### Title

The action uses the first of these that exists.

1. The `title` in the [frontmatter](#page-frontmatter).
2. The first top-level heading, such as `# Getting started`. It is removed from the page content, so it does not appear twice. Only its plain text is used, so `# The *quick* fox` becomes **The quick fox**.
3. The file name, as described in [numbers in file and directory names](#numbers-in-file-and-directory-names).

### Order

BookStack sorts pages by their priority, lower numbers first. The action uses the first of these that exists.

1. The `priority` in the [frontmatter](#page-frontmatter).
2. The number at the start of the file name, as described in [numbers in file and directory names](#numbers-in-file-and-directory-names).
3. `0`.

### Page frontmatter

A Markdown file may start with YAML frontmatter between two `---` lines. All fields are optional.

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
| `title` | Page title. |
| `priority` | Integer sort order. Lower values sort earlier. |
| `tags` | Tag names, or objects with a `name` and a `value`. Numbers and booleans are stored as text. |

The frontmatter follows these rules.

- Only the four fields above are allowed. Any other key fails the file, also keys that other documentation tools use, such as `description` or `sidebar_position`. This way a typo does not go unnoticed.
- Frontmatter that starts with a `---` line must end with a second `---` line, or the file fails.
- The tag names `sync-source`, `sync-hash`, `sync-repo`, `sync-id`, `sync-asset` and `sync-asset-pending` are reserved for tracking and cannot be used.
- Tag names, tag values and the `id` can have at most 191 characters, because BookStack cuts longer tag values. The same limit applies to the path of the file in the repository.

## Numbers in file and directory names

A file or directory name can start with a number that sets its priority, such as `01-intro.md` or `02-operations`. The number must be followed by `-`, `_`, `.` or a space. A name without such a number gives priority `0`, unless the frontmatter or `chapter.yaml` sets one.

Names of architecture decision records are an exception. Their number may come after `adr` and one of the same separators, such as `adr-007-caching.md`, in upper or lower case. No other word before the number is recognized.

When the title of a page or the name of a chapter comes from its file or directory name, the number and its separator are left out. Dashes and underscores become spaces, and the first letter becomes a capital.

| Name | Title or chapter name | Priority |
| --- | --- | --- |
| `01-intro.md` | Intro | `1` |
| `2024-roadmap.md` | Roadmap | `2024` |
| `adr-007-caching.md` | Caching | `7` |
| `ADR_12 storage.md` | Storage | `12` |
| `rfc-001-api.md` | Rfc 001 api | `0` |
| `user_guide.md` | User guide | `0` |
| `02-operations` | Operations | `2` |

The frontmatter, or `chapter.yaml` for a chapter, overrides both. To keep the number in a title, set the title there, such as `title: "ADR 7: Caching"`. The priority still comes from the name.

## Images and attachments

A page can show images and offer files from the repository. Link them with a relative path. The action uploads each file to the page and points the link to the upload.

| Link in the Markdown | Becomes |
| --- | --- |
| An image, such as `![Setup](img/setup.png)` | An image in the gallery of the page. The gallery accepts JPEG, PNG, GIF, WebP and AVIF. |
| A link to a file that matches `attachments`, such as `[Specification](files/spec.pdf)` | An attachment of the page. It keeps its file name. |

Images in these formats are always uploaded. Other files are uploaded only when they match one of the `attachments` globs.

An image in another format, such as SVG, is not uploaded and does not show in BookStack. The same applies to an image in raw HTML, such as `<img src="img/setup.png">`.

```yaml
attachments:
    - "files/**"
    - "**/*.pdf"
targets:
    - path: docs
      book-slug: handbook
```

A file fails its page unless it meets these rules.

- It is inside the repository and outside `.git`.
- It is at most 50 MB, the default limit of BookStack.
- An image has content that matches its extension.
- An attachment has an extension of at most 8 letters or digits.

Every page gets its own copy of a file, also when several pages link it. [Sync behavior](sync-behavior.md#images-and-attachments) explains when a file is uploaded again or deleted.

## Mermaid diagrams

BookStack does not render Mermaid. With `mermaid: true`, the action renders each Mermaid code block and replaces it with a PNG image. The Markdown file keeps the code block, so GitHub and editors still show the diagram.

````markdown
```mermaid
graph LR
    Repository --> BookStack
```
````

```yaml
mermaid: true
targets:
    - path: docs
      book-slug: handbook
```

The action brings Mermaid along and downloads the matching release of Chrome, about 135 MB, when a run has a new or changed diagram. This works on x64 and ARM64 runners. The Ubuntu runners of GitHub need no setup. Other runners may lack [system libraries](workflows.md#render-mermaid-diagrams) that Chrome needs.

- Chrome is kept in the tool cache of the runner, so a self-hosted runner downloads it only once per release.
- Set the environment variable `CHROME_PATH` to use an installed Chrome or Chromium instead of the download.
- Chrome renders the diagrams without network access, so their content never leaves the runner.
- Chrome runs in its sandbox. Where the runner does not allow the sandbox, such as in an unprivileged container, the action starts Chrome without it.
- Diagrams are uploaded like other [images](#images-and-attachments). An unchanged diagram is not rendered again, and a changed one replaces its image.
- A diagram that cannot be rendered fails its page.

### Render with Kroki

A runner that cannot run Chrome can use a [Kroki](https://kroki.io) server instead. Set `kroki-url` in place of `mermaid`.

> [!WARNING]
> **Do not send private documentation to the public server at `kroki.io`.** Kroki receives the full source of every diagram. Run your own Kroki server, for example as a [service container](workflows.md#render-mermaid-diagrams-with-kroki) next to the job.

```yaml
kroki-url: http://localhost:8000
targets:
    - path: docs
      book-slug: handbook
```

`kroki-url` must be an `http` or `https` URL without credentials, a query or a fragment.
