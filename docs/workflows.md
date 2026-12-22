# Workflows

Ready-to-use workflow setups. They all expect the variable `BOOKSTACK_URL` and the secrets `BOOKSTACK_TOKEN_ID` and `BOOKSTACK_TOKEN_SECRET` from the [quick start](../README.md#quick-start), and a `bookstack.yaml` in the repository root.

## Publish on every push to main

The `paths` filter skips runs that cannot change the documentation. The `concurrency` group makes runs wait for each other, so two runs never create the same page at the same time.

```yaml
name: Publish documentation
on:
    push:
        branches: [main]
        paths:
            - "docs/**"
            - bookstack.yaml

permissions:
    contents: read

concurrency:
    group: bookstack
    cancel-in-progress: false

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
```

## Preview changes in a pull request

With `dry-run`, the action only reads from BookStack and lists the planned changes in the job summary of the pull request. Pull requests from forks do not receive the secrets, so the job runs only for branches of the same repository.

```yaml
name: Preview documentation
on:
    pull_request:
        paths:
            - "docs/**"
            - bookstack.yaml

permissions:
    contents: read

jobs:
    preview:
        if: github.event.pull_request.head.repo.full_name == github.repository
        runs-on: ubuntu-latest
        steps:
            - uses: actions/checkout@v7
            - uses: lazybytez/sync-markdown-bookstack-action@v2
              with:
                  url: ${{ vars.BOOKSTACK_URL }}
                  token-id: ${{ secrets.BOOKSTACK_TOKEN_ID }}
                  token-secret: ${{ secrets.BOOKSTACK_TOKEN_SECRET }}
                  delete-orphans: "true"
                  dry-run: "true"
```

## Delete pages of removed files

`delete-orphans` deletes tracked pages whose files are gone, tracked chapters that are empty afterwards, and uploads that a page no longer links. BookStack keeps pages and chapters in its recycle bin, but deletes uploads permanently. Run it once with `dry-run` to check what would be deleted, then enable it in the publish workflow. [Cleanup](sync-behavior.md#cleanup) lists the rules that keep it safe.

```yaml
- uses: lazybytez/sync-markdown-bookstack-action@v2
  with:
      url: ${{ vars.BOOKSTACK_URL }}
      token-id: ${{ secrets.BOOKSTACK_TOKEN_ID }}
      token-secret: ${{ secrets.BOOKSTACK_TOKEN_SECRET }}
      delete-orphans: "true"
```

## Render Mermaid diagrams

Set `mermaid: true` in the configuration. The action downloads Chrome when it has a diagram to render. See [Mermaid diagrams](configuration.md#mermaid-diagrams).

The Ubuntu runners of GitHub need no further setup. A minimal self-hosted runner or job container may lack libraries that Chrome needs. Install them in a step before the sync, or add them to the image of the runner. The package names are those of Ubuntu 24.04 and Debian 13.

```yaml
steps:
    - uses: actions/checkout@v7
    - run: |
          sudo apt-get update
          sudo apt-get install --yes --no-install-recommends \
              fonts-liberation libasound2t64 libatk-bridge2.0-0 libgbm1 libnss3 \
              libxcomposite1 libxdamage1 libxfixes3 libxkbcommon0 libxrandr2
    - uses: lazybytez/sync-markdown-bookstack-action@v2
      with:
          url: ${{ vars.BOOKSTACK_URL }}
          token-id: ${{ secrets.BOOKSTACK_TOKEN_ID }}
          token-secret: ${{ secrets.BOOKSTACK_TOKEN_SECRET }}
          config: |
              mermaid: true
              targets:
                  - path: docs
                    book-slug: handbook
```

## Render Mermaid diagrams with Kroki

Use this only when Chrome cannot run on the runner. The Mermaid container of Kroki is a download of about 500 MB, on every run of a runner that does not keep its images. The `curl` step waits until the container is ready.

```yaml
jobs:
    publish:
        runs-on: ubuntu-latest
        services:
            mermaid:
                image: yuzutech/kroki-mermaid:0.38.0
                ports:
                    - 8000:8002
        steps:
            - uses: actions/checkout@v7
            - run: curl --retry 30 --retry-all-errors --retry-delay 1 --silent --fail --output /dev/null http://localhost:8000/health
            - uses: lazybytez/sync-markdown-bookstack-action@v2
              with:
                  url: ${{ vars.BOOKSTACK_URL }}
                  token-id: ${{ secrets.BOOKSTACK_TOKEN_ID }}
                  token-secret: ${{ secrets.BOOKSTACK_TOKEN_SECRET }}
                  config: |
                      kroki-url: http://localhost:8000
                      targets:
                          - path: docs
                            book-slug: handbook
```

## Use the counts in later steps

Each output is a count of pages and chapters. This step runs only when the sync created or deleted something.

```yaml
- id: bookstack
  uses: lazybytez/sync-markdown-bookstack-action@v2
  with:
      url: ${{ vars.BOOKSTACK_URL }}
      token-id: ${{ secrets.BOOKSTACK_TOKEN_ID }}
      token-secret: ${{ secrets.BOOKSTACK_TOKEN_SECRET }}
- if: steps.bookstack.outputs.created != '0' || steps.bookstack.outputs.deleted != '0'
  run: echo "BookStack structure changed"
```

## Keep the configuration out of the repository root

Point `config-file` to the file. The path is relative to the repository root and must stay inside the repository.

```yaml
- uses: lazybytez/sync-markdown-bookstack-action@v2
  with:
      url: ${{ vars.BOOKSTACK_URL }}
      token-id: ${{ secrets.BOOKSTACK_TOKEN_ID }}
      token-secret: ${{ secrets.BOOKSTACK_TOKEN_SECRET }}
      config-file: .github/bookstack.yaml
```
