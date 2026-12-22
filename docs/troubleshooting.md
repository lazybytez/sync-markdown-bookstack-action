# Troubleshooting

Find the message from the log or the job summary below. Parts in angle brackets, such as `<path>`, stand for the values of your run.

A failed page, chapter or target does not stop the others. The step fails at the end and lists every failed item, so one run shows all problems at once.

## Configuration

These errors stop the run before anything is written.

| Message | Cause and fix |
| --- | --- |
| `Set either config or config-file, not both` | Remove one of the two inputs. |
| `Could not read config file "<path>": ENOENT` | No configuration was given and `bookstack.yaml` does not exist, or the `config-file` path is wrong. The path is relative to the repository root. Check that the workflow runs `actions/checkout` first. |
| `Could not read config file "<path>": resolves outside the workspace` | The config file, or a symlink to it, points outside the repository. Move the file into the repository. |
| `invalid YAML: <details>` | The YAML does not parse. Duplicate keys count as invalid. For the `config` input, check that the block starts with `config: \|` and that its lines are indented the same way. |
| `unknown key "<key>"` | A key is misspelled or not supported. See the [configuration reference](configuration.md). |
| `targets must be a non-empty list` | Add at least one target. |
| `target <n> (path "<path>"): set book-id, book-slug, chapter-id or chapter-slug` | The target has no destination. See [destination](configuration.md#destination). |
| `target <n> (path "<path>"): set only one of book-id or book-slug` | Name the book once, by ID or by slug. |
| `target <n> (path "<path>"): chapter-id cannot be combined with book-id, book-slug or chapter-slug` | A chapter ID is enough on its own. Remove the other keys. |
| `target <n> (path "<path>"): chapter-slug needs book-id or book-slug, because chapter slugs are only unique within a book` | Add the book of the chapter. |
| `target <n> (path "<path>"): book-id must be a positive integer` | Use the numeric ID from BookStack. To name the book by its URL slug, use `book-slug` instead. |
| `repo-tag must be false or a non-empty string` | Set a text such as `owner/repository`, or `false`. |
| `repo-tag can have at most 191 characters` | Use a shorter value. BookStack cuts longer tag values. |
| `mermaid must be true or false` | Use `true` to render diagrams with Chrome. For a Kroki server, set `kroki-url` instead. |
| `set only one of mermaid or kroki-url` | Remove `kroki-url` to render with Chrome, or `mermaid` to render with Kroki. |
| `kroki-url must be an http or https URL` | Set the full address of the Kroki server, such as `http://localhost:8000`. |
| `kroki-url must not contain credentials, a query or a fragment` | Remove them. Kroki is reached without authentication, so run it next to the job. |
| `Set GITHUB_REPOSITORY or configure repo-tag` | The action runs outside GitHub Actions. Set `repo-tag` in the configuration. |

## Targets

These errors fail one target. The other targets still sync.

| Message | Cause and fix |
| --- | --- |
| `Could not access target path "<path>" (ENOENT)` | The path does not exist in the checkout. Paths are relative to the repository root. |
| `target path "<path>" resolves outside the workspace` | The path, or a symlink in it, leads outside the repository. |
| `target path "<path>" is a file, so include and exclude do not apply` | Remove `include` and `exclude` from a single-file target. |
| `resolves to the same path as target <n>` | Two targets point to the same directory or file, for example `docs` and `./docs/`. Keep one of them. |
| `GET /books/<id> failed (HTTP 404): ...` or `GET /chapters/<id> failed (HTTP 404): ...` | The book or chapter does not exist, or the token's user cannot see it. |
| `BookStack has no book with the slug "<slug>"` or `BookStack has no chapter with the slug "<slug>" in book <book>` | The slug is wrong, the book or chapter was renamed, or the token's user cannot see it. Copy the slug from the current URL in BookStack. |

## Pages and chapters

These errors fail one page or chapter.

| Message | Cause and fix |
| --- | --- |
| `frontmatter has no closing delimiter` | The file starts with `---` but has no second `---` line. Close the frontmatter, or remove the first line. |
| `<file>: unknown key "<key>"` | The frontmatter or `chapter.yaml` has a key the action does not know, such as `description` in a page. Remove it, or keep the file out of the target. See [page frontmatter](configuration.md#page-frontmatter). |
| `A sync source can have at most 191 characters` | The repository path of the file is too long for a BookStack tag. Shorten the path. The same limit applies to the `id`, tag names and tag values. |
| `Duplicate page id "<id>" in <files>` | Two files use the same frontmatter `id`. Give each file its own. |
| `Ambiguous page "<name>": BookStack IDs <ids>` | Several untracked pages in the book have this name, so the action cannot tell which one to take over. Rename or delete the extra pages in BookStack. See [taking over existing pages](sync-behavior.md#taking-over-existing-pages). |
| `BookStack page <id> has duplicate tracking tags` | The page has a tracking tag twice, usually after a manual edit. Remove the extra `sync-` tags in BookStack. |
| `<file>: priority must be an integer` | Use a whole number for `priority` in the frontmatter or `chapter.yaml`. |
| `<file>: each tag must be a name or a name/value pair` | Write tags as plain names or as objects with `name` and `value`. See [page frontmatter](configuration.md#page-frontmatter). |
| `chapter metadata must be a regular file inside the chapter directory` | `chapter.yaml` is a directory or a symlink to a file outside its chapter directory. |

## Images and attachments

These errors fail the page that links the file. See [images and attachments](configuration.md#images-and-attachments).

| Message | Cause and fix |
| --- | --- |
| `Could not read image "<link>": ENOENT` or `Could not read attachment "<link>": ENOENT` | The linked file does not exist. Fix the path, which is relative to the Markdown file. |
| `... resolves outside the workspace` or `... resolves inside Git metadata` | The link, or a symlink in it, leads outside the repository or into `.git`. Such files are never uploaded. |
| `... must be a regular file no larger than 50000 KiB` | The file is a directory, a device or larger than 50 MB. |
| `file contents do not match the image format` | The content of the image does not fit its extension, such as a JPEG named `.png`. Rename or convert it. |
| `attachment extension must be at most 8 letters or digits` | Rename the file, or leave it out of the `attachments` globs. |
| `BookStack did not return a valid image for "<path>"` | BookStack answered the upload with something unexpected, for example after a plugin changed the upload. The next run tries again. |
| `image ownership changed during sync` or `image changed during sync` | Someone changed the page or the upload in BookStack while the action replaced it. The next run tries again. |
| `BookStack returned an ambiguous upload for a pending image` | Two uploads on the page fit an upload that an interrupted run started. Delete the extra one in BookStack. |
| `Could not render diagram <n>: Mermaid could not render the diagram: <details>` | The Mermaid source has an error. The details name it. Diagrams are numbered from the top of the page. |
| `Could not render diagram <n>: Chrome could not be downloaded: <details>` | The runner cannot reach `storage.googleapis.com`. Allow it, or install Chrome and set `CHROME_PATH`. |
| `Could not render diagram <n>: Chrome needs the system library <name>, which the runner does not have` | Install the packages listed in [render Mermaid diagrams](workflows.md#render-mermaid-diagrams). |
| `Could not render diagram <n>: Chrome could not start: <details>` | `CHROME_PATH` is wrong, or the runner does not allow Chrome to run. |
| `Could not render diagram <n>: Kroki is not reachable at <origin>` | Kroki is not running or not ready. In a workflow, wait for it as shown in [render Mermaid diagrams with Kroki](workflows.md#render-mermaid-diagrams-with-kroki). |
| `Could not render diagram <n>: Kroki could not render the diagram (HTTP 400): <details>` | The Mermaid source has an error. The details name it. |
| `Could not render diagram <n>: Kroki did not return a PNG image` | `kroki-url` points to a server that is not Kroki. |

## BookStack requests

| Message | Cause and fix |
| --- | --- |
| `failed (HTTP 401)` | The token ID or secret is wrong, or the token expired. |
| `failed (HTTP 403)` | The role of the token's user lacks a permission. It needs access to the system API and permission to create and update pages, chapters, images and attachments in the book, and to delete them with `delete-orphans`. |
| `Invalid BookStack base URL` | Set `url` to the full `http` or `https` address of the installation, such as `https://docs.example.com`. The action adds `/api` itself. |
| `network error after 3 attempts` | BookStack could not be reached. The runner needs network access to the installation, which matters for self-hosted BookStack behind a firewall. |
| `network error, write outcome unknown` | The connection broke during a create or an upload. The page or upload may exist now. The next run finds it by the tags of the page and continues. |

Rate limit answers with HTTP 429 are retried automatically.

## Warnings

Warnings do not fail the run.

| Message | Meaning |
| --- | --- |
| `Leaving BookStack page <id> alone: "<path>" is tracked there by <repository>` | Another repository syncs a file with the same path into this book, and the action creates a separate page. Give the repositories different `repo-tag` values or different books. If the named repository is this one under an old name, set `repo-tag` to that old name instead. |
| `Keeping chapter "<name>" (<id>) because it still contains ...` | Cleanup would delete the chapter, but it holds pages that the action does not own. Move or delete them in BookStack. |
| `Skipping orphan cleanup because an item in this target failed` | Fix the failure first. Cleanup runs again on the next successful run. |
| `Skipping orphan cleanup because another target of this book failed` | A file of the failed target may still use a page that cleanup would delete. Fix that failure first. |
| `Skipping orphan cleanup because repo-tag is disabled` | Cleanup needs `repo-tag` to know which pages belong to this repository. |
| `<file>: link "<url>" points to no file in the repository` | The linked file does not exist, or it is in `.git`. The link stays as written. Fix the path, which is relative to the Markdown file. |
| `<file>: link to "<target>#<anchor>" does not match a heading, so it opens the page` | The linked file has no heading for this anchor. Fix the anchor, or link the page without one. |

## Unexpected results

| Symptom | Cause |
| --- | --- |
| A page was created again instead of updated after a move | Files without a frontmatter `id` are tracked by their path. Add an `id` before moving a file. See [tracking](sync-behavior.md#tracking). |
| Tags added in BookStack disappeared | The action replaces all tags of its pages. Set tags in the frontmatter or `chapter.yaml`. |
| A link in BookStack goes to GitHub instead of a page | The linked page is not synced, for example because it failed or its file is excluded by a glob. See [links](sync-behavior.md#links). |
| A link in BookStack is unchanged | Links in raw HTML are not rewritten, and outside GitHub Actions links to files that are not synced stay as written. |
| An image does not show in BookStack | The image has a format that BookStack does not accept, such as SVG, or it is in raw HTML. See [images and attachments](configuration.md#images-and-attachments). |
