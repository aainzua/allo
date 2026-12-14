# Allo setup for coding agents

You are a coding agent setting up Allo for the person you work with. Follow these steps in order. Every step can be run again safely, so use the same steps to repair or update an existing installation.

Rules for the whole setup:

- Tell the person what you are about to do before each step that changes their machine. Ask before choosing a location they did not mention.
- Never ask for, read, or echo passwords, API tokens, or other secrets in the conversation. Give the person the exact command to run in their own terminal instead.
- Every `allo` command prints one JSON document. Check `ok`. On failure, read `error.code`, `error.message`, and `error.details` before you decide what to do next.
- On Windows PowerShell, call `allo.cmd` instead of `allo` if script execution policy blocks `allo.ps1`.

## 1. Check prerequisites

Run `git --version` and `node --version`. Allo needs Node.js 22.18 or newer with npm. If Node.js is missing or older, stop and ask the person to install a current LTS release from https://nodejs.org (or through their version manager). Then continue.

## 2. Install the Allo CLI

If the person already has an Allo checkout, use it and run `git pull` there. Otherwise ask where they keep repositories, and clone it there:

```sh
git clone https://github.com/aainzua/allo.git
```

From the checkout root:

```sh
npm ci
npm link
allo setup
```

`npm link` puts `allo` on PATH and links it to the checkout, so later `git pull` updates the command. `allo setup` checks Node.js and PATH and lists any registered profiles. It also installs the `allo` agent skill globally for every harness on the machine. It always links the shared `~/.agents/skills`, Claude Code, Codex, and GitHub Copilot. It also links Gemini CLI/Antigravity, Cursor, OpenCode, Factory Droid, Pi, Kiro, Windsurf, and Qwen Code when their config directory exists. `harnesses` in the result lists where it linked. If the person uses a harness that is missing from that list, start it once so it creates its config directory, then run `allo setup` again.

Read the `allo setup` result:

- `ready: true` means the core installation is complete. The global skill installation is required: do not continue while a skill link has status `conflict` unless the person declined to replace it.
- Otherwise, follow each line in `next`. If `cli.current` is `false`, another Allo installation comes first on PATH. Tell the person which `cli.path` is involved before you change it.
- A skill link with status `conflict` means that directory already contains something else (`current` shows what it is). Show this to the person. With their consent, run `allo setup --replace`. That command moves the old entries to the `backups` directory it reports.

Check the result with `allo --version`.

## 3. HMY plugins, including SHOFIA SQL

HMY plugins live in the private repository `hmygroup/allo-plugins`. Check whether the person can read it. Use whichever of these is available:

```sh
gh repo view hmygroup/allo-plugins --json name
git ls-remote git@github.com:hmygroup/allo-plugins.git HEAD
```

If both fail with "not found", "permission denied", or an authentication error, skip this section. Tell the person that HMY plugins need access to `hmygroup/allo-plugins` on GitHub. If `gh` is installed but not signed in, they can run `gh auth login` and then ask you to retry.

If they have access, the HMY setup is part of this installation. Clone it next to the Allo checkout. Use SSH if `git ls-remote` worked. Otherwise use the GitHub CLI credential helper:

```sh
git clone git@github.com:hmygroup/allo-plugins.git
# or
git -c credential.helper= -c 'credential.helper=!gh auth git-credential' clone https://github.com/hmygroup/allo-plugins.git
```

From that checkout, install the dependencies without running lifecycle scripts:

```sh
npm ci --ignore-scripts
```

By default the bootstrap sets up Jira, deployments, and every SHOFIA SQL environment with its real database connection. The connection details (server, instance, database, SQL user) come in the repository templates; only passwords stay out of it.

| Profile | Gives | Database | Needs |
| --- | --- | --- | --- |
| `hmy-jira` | HMY Jira operations (`allo-jira` skill) | | Jira login |
| `hmy-git` | `development` → `staging` deployments (`allo-git` skill) | | Jira login for ticket updates |
| `shofiadesktopspain-test`, `-inv`, `-pre`, `-pro` | SHOFIA Desktop Spain (`allo-shofia` skill) | `SG001_TEST`, `SG001_INV`, `FUSION`, `SG001` | ODBC Driver 18, Windows account with access |
| `shofiadesktopfrance-pre`, `-pro` | SHOFIA Desktop France | `SG081` | ODBC Driver 18, Windows account with access |
| `shofiaweb-test`, `-pre`, `-precan` | SHOFIA Web (Azure SQL) | `ShofiaCanary`, `ShofiaEurope`, `ShofiaCanary` | `SHOFIAWEB_PASSWORD` for the `HMY_WEB` login |
| `hmy-bi` | SSRS report generation (`allo-bi` skill) | SG032 | Only on request |

Run the bootstrap. Without arguments it uses the `default` group (`hmy-jira`, `hmy-git`, and every SHOFIA profile). If the person asks for fewer or more, pass profile names or the groups `shofia` or `all`:

```sh
npm run bootstrap
```

It creates the `*.local.json` profiles in the checkout, installs their catalog plugins, registers the profile names, links the HMY skills (`allo-jira`, `allo-git`, `allo-bi`, `allo-shofia`) globally like `allo setup`, checks the Jira login, and runs `SELECT DB_NAME()` against every SQL connection. It prints one JSON document:

- `error.code: allo_outdated` means the Allo CLI is too old. Update it as described at the end of this file, then retry.
- `skills[].conflicts` lists skill directories that already hold something else. Handle them as in step 2. With consent, rerun with `--replace` appended.
- `credentials[]` lists each connection with `ready`. Where `ready` is false, `missing` says why: `login` (Jira), `password`, `driver` (ODBC Driver 18), `network` (VPN or corporate network), `access` (the account has no permission on that database), or `error`.
- `next` lists the remaining steps in order, saying who acts. Leave secrets to the person, as below.

Run the bootstrap again after each fix until `ready` is `true`. Stop when the only connections left need something the person cannot provide now, such as database access for an environment they do not use. Report those instead of retrying.

### Credentials

The person runs these commands themselves. Do not run them with a secret you would have to see.

- **Jira** (`hmy-jira`, `hmy-git`): they need an Atlassian API token from https://id.atlassian.com/manage-profile/security/api-tokens. In PowerShell:

  ```powershell
  $email = Read-Host 'Atlassian account email'
  (Get-Credential -UserName $email -Message 'Jira API token').GetNetworkCredential().Password | allo.cmd login jira-hmy --email $email --profile hmy-jira
  ```

  Profiles using the same `jira-hmy` connection share this login.
- **SHOFIA Web**: the three environments share the `HMY_WEB` SQL login. The person gets its password from their team and saves it for their Windows user with a masked prompt:

  ```powershell
  [Environment]::SetEnvironmentVariable('SHOFIAWEB_PASSWORD', [Net.NetworkCredential]::new('', (Read-Host 'SHOFIAWEB_PASSWORD' -AsSecureString)).Password, 'User')
  ```

  The bootstrap reads the saved value right away. Harnesses see it after a restart.
- **SHOFIA Desktop**: no password. The person needs Microsoft ODBC Driver 18 for SQL Server (x64) from https://learn.microsoft.com/sql/connect/odbc/download-odbc-driver-for-sql-server, the corporate network or VPN, and a Windows account with read access to each database.

## 4. Verify

```sh
allo setup
allo profile list
allo discover --profile <profile>
```

Run `allo discover` once for each profile you set up. It checks plugin composition without contacting external systems. If any plugin fails to load, report its error. If you set up HMY profiles, run `npm run bootstrap -- <profiles>` once more in `allo-plugins` and confirm that each connection is `ready`.

## 5. Report back

Summarize for the person:

- The Allo version and the checkout paths.
- The harnesses where the skills were installed globally, and any conflicts left unresolved.
- The registered profiles, which SQL connections answered, and which still need credentials, drivers, network, or access.
- They must restart their agent harness (or open a new session) to load newly linked skills.

To update later: run `git pull`, `npm ci`, and `npm link` in the Allo checkout, then `allo setup`. In `allo-plugins`, run `git pull`, `npm ci --ignore-scripts`, and `npm run bootstrap`.
