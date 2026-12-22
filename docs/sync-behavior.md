# Sync behavior

The repository is the source of truth. Each run brings BookStack in line with the files and writes only what changed. This guide explains how the action finds its pages again, when it takes over or deletes content, and what it cannot do.

## Tracking

Every page and chapter that the action writes gets these tags.

| Tag | Value |
| --- | --- |
| `sync-source` | Path of the file or directory in the repository. |
| `sync-hash` | Hash of the synced content. An unchanged page is skipped without a write. |
| `sync-repo` | The `repo-tag` of the configuration, which names the repository that owns the page. Left out when `repo-tag` is `false`. |
| `sync-id` | The `id` from the frontmatter, if the file has one. |
| `sync-asset` | One per upload of the page, see [images and attachments](#images-and-attachments). |
| `sync-asset-pending` | An upload that was started but not finished yet. |

### How a file finds its page

The action looks for the page of a file in this order.

1. A page of this repository with the same `sync-id`.
2. A page of this repository with the same `sync-source`.
3. An untracked page to [take over](#taking-over-existing-pages).
4. If there is none, the action creates a new page.

This leads to the following behavior.

- A changed title updates the existing page.
- A file with an `id` keeps its page when it moves to another directory or chapter of the same book. The page gets the new path.
- A file without an `id` that moves gets a new page.
- Adding an `id` to a file that was synced before keeps its page.

### Tags set in BookStack

The action sets all tags of its pages and chapters. Tags added by hand in BookStack are removed on the next change of the file. Set tags in the [frontmatter](configuration.md#page-frontmatter) or in `chapter.yaml` instead.

## Several repositories in one book

Several repositories can sync into the same book. Each one marks its pages with its own `repo-tag` and never changes or deletes the pages of another one. When another repository already syncs a file with the same path, the action warns about it and creates a separate page.

Keep the `repo-tag` of a repository stable. It defaults to the repository name, so renaming the repository changes it. Set `repo-tag` explicitly if that can happen, see [limitations](#limitations).

## Taking over existing pages

When a file has no tracked page yet, the action looks for an existing page it can take over. This is how pages created by version 1, or written by hand, become synced pages.

1. The action searches the target book for pages with the same name and without tracking tags. For a chapter target, it searches only the target chapter.
2. Version 1 named pages after the raw text of their first heading. A page named ``Using `task` runner`` is therefore found for the heading ``# Using `task` runner`` as well.
3. If exactly one page matches, the action takes it over. The page keeps its history, links and comments.
4. If several pages match, the file fails and the report lists their IDs. Nothing is changed.

Chapters are taken over by name in the same way. Run the first sync with `dry-run` to see which pages will be taken over.

## Links

Relative links work in the repository, on GitHub and in BookStack. The action rewrites them when it syncs a page, so the files in the repository keep their relative links.

| Link in the Markdown | Link in BookStack |
| --- | --- |
| A synced Markdown file, such as `[Setup](setup.md)` | The page, by its permalink `/link/<id>`. It keeps working when the page is renamed or moved. |
| A heading of a synced file, such as `[Deploy](setup.md#deploy)` or `[Deploy](#deploy)` | The same heading in BookStack. The anchor is matched by the text of the heading, so GitHub style anchors work. |
| The directory of a chapter, such as `[Operations](../02-operations/)` | The chapter. |
| The directory of a book target | The book. |
| Any other file or directory in the repository | The file or directory on GitHub, see below. |
| A file that matches `attachments` | The attachment, see [images and attachments](#images-and-attachments). |

Links to GitHub use the branch or tag of the run, so they do not change with every commit. A run for a pull request uses its base branch, which the sync after the merge uses as well. A run without a branch or tag uses its commit. Outside GitHub Actions, links to other files stay as written.

- A link to a file that does not exist, is outside the repository or is in `.git` stays as written, and the action warns about it.
- A link to a heading that the file does not have opens the page, and the action warns about it.
- A link to a page that is not synced yet, for example because it failed, goes to the file on GitHub until a later run syncs the page.
- A link with a scheme, such as `https:` or `mailto:`, and a link that starts with `/` stay as written.
- A reference link, such as `[Setup][setup]`, becomes an inline link when it is rewritten.
- Links in raw HTML, such as `<a href="setup.md">`, are not rewritten.

A page that links to a page created later in the same run is written a second time once that page exists. The report shows it once.

## Images and attachments

The action uploads the images and attachments that a page links, see [images and attachments](configuration.md#images-and-attachments). BookStack cannot tag uploads, so the page keeps the list. Each upload gets a `sync-asset` tag on the page with a hash of the file's path and a hash of its content.

- An unchanged file is not uploaded again.
- A changed file replaces its upload. The upload keeps its ID and URL.
- Images are named `sync-<random>.<extension>` in the gallery. Attachments keep their file name.
- A `sync-asset-pending` tag marks an upload before the file is sent. If a run stops halfway, the next run finds the upload and records it. It does not upload a second copy. It finds an image by its name and an attachment by its extension and content.
- When the action takes over a page, it does not trust the upload tags already on it. It uploads the files of the page again and leaves the existing ones alone.
- A [Mermaid diagram](configuration.md#mermaid-diagrams) counts as an image. It is identified by its position on the page, so changing the second diagram does not touch the upload of the first. A diagram is rendered only when its source changed. A dry run renders nothing.

## Cleanup

Cleanup is off by default. With `delete-orphans: "true"`, the action deletes the following once all targets are synced.

- Tracked pages whose file is gone.
- For book targets, tracked chapters whose directory is gone, once they contain no pages.
- Images and attachments that a page recorded but no longer links. Their records are removed from the page.

BookStack moves deleted pages and chapters to its recycle bin, where they can be restored. Images and attachments have no recycle bin, so they are deleted permanently. Their files stay in the repository history. Books are never deleted.

### What is never deleted

- Pages and chapters without tracking tags, or with the tags of another repository.
- The page of a file that still exists but is excluded by a glob.
- A page whose `id` is still used by a file in another target of the same book.
- A tracked chapter that still contains other pages. The action warns about these pages.
- A page or chapter that was moved or retagged since the run started. The action reads it again right before deleting it.
- The pages of a target that was removed from the configuration.
- The pages of a target whose path no longer exists, because the target fails. This includes a directory whose last file was removed, since Git does not keep empty directories. Delete these pages in BookStack and remove the target.
- Images and attachments that the page does not record, such as uploads made by hand.
- An image or attachment that the page still links, also in its HTML.

### When cleanup is skipped

Cleanup is skipped with a warning in these cases.

- Anything in the target failed.
- Another target of the same book failed, because its files may still use a page that cleanup would delete. A failed target whose book is not known yet, such as one with `book-slug` or `chapter-id`, counts for every book.
- `repo-tag` is `false`, because then the action cannot tell its pages from others.

### Permissions in BookStack

The BookStack API shows only what the user of the token can see. A chapter that looks empty to the action can still contain pages hidden from that user, and they go to the recycle bin together with the chapter.

The action recognizes its pages by their tracking tags. A BookStack user who can edit the tags of a page in a synced book can therefore make the action treat it as one of its own pages, and the attachments of that page as its own uploads. Give tag editing rights in synced books only to people who may also delete there.

An interrupted attachment upload is recognized by its extension and content. An attachment added by hand to the same page with the same extension and content in that moment would be taken over as well.

## Dry runs

With `dry-run: "true"`, the action reports every planned create, update, takeover and deletion without writing to BookStack. Combine it with `delete-orphans` to preview a cleanup. The outputs and the job summary then count the planned operations.

## Limitations

**Moves and renames**

- Moving a file without an `id` creates a new page. Moving a file to another book always creates a new page there.
- Renaming a directory creates a new chapter.
- Changing the `id` of a file creates a new page. The page with the old `id` stays until it is deleted by hand.
- Changing `repo-tag`, also by renaming the repository while it is not set, creates a second copy of every page. The old pages belong to the old value and are never deleted.

**Content**

- An empty Markdown file becomes a page that contains only an HTML comment, because BookStack does not accept empty pages.

**Setup and direction**

- Destination books and the chapters of chapter targets must exist before the first run.
- The sync only runs from the repository to BookStack. Changes made in BookStack are overwritten by the next change of the file and never reach the repository.
