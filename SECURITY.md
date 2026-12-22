# Security Policy

## Supported versions

| Version | Supported |
| --- | --- |
| 2.x | Yes |
| 1.x | No |

Security fixes are released as a new 2.x version. The `v2` tag always points to the latest one.

## Reporting a vulnerability

Do not open a public issue for a vulnerability, because that exposes users before a fix is available. Send the report to [security@lazybytez.de][security-email] instead, with these details.

- A description of the vulnerability.
- The affected version.
- Steps to reproduce it.
- The impact you see.

You get an acknowledgment within 48 hours and a first assessment of severity and scope within 7 days.

## Disclosure

Please give us time to release a fix before you publish any details. We agree on a disclosure date with you. Without an agreement, details may be published 90 days after the first report.

Reporters are credited in the release notes unless they prefer to stay anonymous. Please say so in your report.

## What counts as a vulnerability

The action runs in GitHub Actions with a BookStack API token and writes to BookStack. Please report anything that breaks one of these promises.

- The API token never appears in logs, the job summary or error messages, and is never sent to another host than the configured BookStack installation.
- Only files inside the workspace are read. Paths, globs and symlinks cannot reach files outside it or in `.git`.
- The action changes and deletes only pages and chapters that carry the tracking tags of its own repository, and only uploads that such a page records. The one exception is an untracked page or chapter with the name of a synced one, which the action [takes over](docs/sync-behavior.md#taking-over-existing-pages). Content of other repositories stays untouched.
- A dry run never writes to BookStack.
- A Mermaid diagram cannot reach the network, the files of the runner or the API token while it is rendered.
- File names and content from the repository cannot inject workflow commands into the log or HTML into the job summary.

Known trade-offs that are documented and not vulnerabilities are listed in the [sync behavior guide](docs/sync-behavior.md#permissions-in-bookstack), for example that BookStack users who can edit tags in a synced book can make a page look like one of the action's own pages.

## Using the action safely

- Create a dedicated BookStack user for the action. Give its role access to the API and only to the books it syncs, and the delete permission only if you use `delete-orphans`.
- Store the token ID and secret as GitHub secrets, never in the workflow or the configuration.
- Pin the action to a commit SHA if your supply chain rules require it, and let Renovate or Dependabot update the pin.
- Run the sync only for branches you trust. Pull requests from forks do not receive secrets, so use `dry-run` previews only for branches of the same repository, as in the [workflow examples](docs/workflows.md#preview-changes-in-a-pull-request).

<!-- Variables -->

[security-email]: mailto:security@lazybytez.de
