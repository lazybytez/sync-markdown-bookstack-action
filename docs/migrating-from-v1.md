# Migrating from v1

Version 2 replaces the inputs `book-id`, `chapter-id` and `path` with a YAML configuration. The connection inputs `url`, `token-id` and `token-secret` stay the same.

Here is a version 1 step that syncs a directory into a book.

```yaml
- uses: lazybytez/sync-markdown-bookstack-action@v1.0.0
  with:
      url: ${{ vars.BOOKSTACK_URL }}
      token-id: ${{ secrets.BOOKSTACK_TOKEN_ID }}
      token-secret: ${{ secrets.BOOKSTACK_TOKEN_SECRET }}
      book-id: 12
      path: "docs/**/*.md"
```

In version 2, the same selection is a target with a directory and an include glob.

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

For a version 1 step with `chapter-id`, use `chapter-id` in the target instead of `book-id`. Several version 1 steps can become several targets of one step.

## What changes on the first run

The first run takes over the pages that version 1 created, by matching their names in the target book. Their history and links stay. A name that matches several pages fails the file without changing any of them. See [taking over existing pages](sync-behavior.md#taking-over-existing-pages) for the details.

A book target now turns first-level directories into chapters, so pages of subdirectories move into new chapters. To keep all pages in one existing chapter as before, configure that chapter as the target with `chapter-id`.

Preview the first run with `dry-run: "true"` to see what will be taken over, created and moved.
