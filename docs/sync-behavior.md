# Sync behavior

This guide explains how the action recognizes its pages, when it deletes content, and what it cannot do.

## Tracking

Every page and chapter the action writes gets tracking tags.

| Tag | Value |
| --- | --- |
| `sync-source` | Repository-relative path of the file or directory. |
| `sync-hash` | Hash of the synced content, so unchanged pages are skipped without a write. |
| `sync-repo` | Repository that owns the page, the `repo-tag` of the configuration. Left out when `repo-tag` is `false`. |
| `sync-id` | The frontmatter `id` of the page, if it has one. |

A page is found again by its `sync-id` first and by its `sync-source` otherwise. A renamed title therefore updates the existing page. A file with an `id` keeps its page when it moves to another directory or chapter of the same book, and the page gets the new source path. Adding an `id` to a file that was synced before also keeps its page.

The tags replace all other tags of a synced page or chapter, so tags added by hand in BookStack are lost on the next change. Set tags in the frontmatter or in `chapter.yaml` instead.

## Several repositories in one book

Content tracked by another repository is never changed or deleted. When such a page has the same source path as one of your files, the action reports a warning and creates a page of its own. Several repositories can therefore sync into the same book.

## Taking over existing pages

When the action finds no tracked page for a file, it looks for a page with the same name and without tracking tags in the target book, or for a chapter target in the target chapter. If there is exactly one, the action takes it over and keeps its history, links and comments. This is how pages created by version 1 move to version 2. Version 1 named a page after the raw text of its first heading, so a page named ``Using `task` runner`` is found for the heading ``# Using `task` runner`` as well. A page written by hand in BookStack with the same name is taken over in the same way. If several pages match, the file fails and the report lists their IDs. Chapters are taken over by name in the same way.

Run the first sync with `dry-run` to see which pages will be taken over.

## Cleanup

Set `delete-orphans: "true"` to delete tracked pages whose source files are gone. For book targets, a tracked chapter whose directory is gone is deleted once it contains no pages. BookStack keeps deleted items in its recycle bin, where they can be restored. Books are never deleted.

To keep the cleanup safe, the action follows these rules.

- Pages and chapters without tracking tags or with the tags of another repository are never deleted.
- An existing file that is excluded by a glob keeps its page.
- A page whose `id` is still used by a file in another target of the same book is kept.
- A tracked chapter that still contains other pages is kept, and the action warns about them.
- Before deleting, the action reads the page or chapter again and skips it if it was moved or retagged in the meantime.
- Cleanup is skipped for a target in which anything failed, when another target of the same book failed, and when `repo-tag` is `false`.

The BookStack API only shows content that the token's user can see. A chapter that looks empty to the action can still contain pages hidden from that user, and they go to the recycle bin together with the chapter.

Ownership is read from the tracking tags. A BookStack user who can edit the tags of a page in a synced book can therefore make the action treat it as one of its own pages. Give tag editing rights in synced books only to people who may also delete there.

## Dry runs

Set `dry-run: "true"` to report the planned creates, updates, adoptions and deletions without writing to BookStack. Combine it with `delete-orphans` to preview a cleanup. The outputs and the job summary then count the planned operations.

## Limitations

- Moving a file without an `id` creates a new page. Moving a file to another book always creates a new page there.
- Changing the `id` of a file creates a new page. The page of the old `id` keeps its source and stays until it is deleted by hand.
- Changing `repo-tag`, also by renaming the repository while it is not set, creates a second copy of every page. The old pages belong to the old value and are never deleted.
- Renaming a directory creates a new chapter.
- Destination books and chapter targets must exist before the first run.
- Local image files are not uploaded. Use image URLs that BookStack readers can open.
- Relative links between Markdown files are sent unchanged, so they work in the repository but not in BookStack.
- An empty Markdown file becomes a page that contains only an HTML comment, because BookStack does not accept pages without content.
- The sync only runs from the repository to BookStack. Changes made in BookStack are overwritten by the next change of the file and never reach the repository.
