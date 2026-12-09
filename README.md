# Tyrant Engine

Tyrant is a local MCP orchestrator for coding agents. It applies its Matt Pocock inspired workflow, routes specialist skills, and can add project context from AI-Memory and Graphify. Tyrant does not make model requests itself.

## Tyrant 0.1.2

Version 0.1.2 adds Linux x64 support and updates the install and update flows so each one refreshes the latest stable AI-Memory runtime, Graphify package, `uv`, and supported skills from their upstream repositories. The installers verify release and runtime SHA-256 digests, install Bun and Tyrant dependencies in user-owned locations when needed, and keep provider setup warnings advisory.

This release also ensures a missing provider or skill cannot block a user's prompt, adds state cleanup controls, and excludes Graphify's generated `graphify-out/` folder through the repository's local Git exclude file without changing `.gitignore`.

## Install

Tyrant supports Windows x64 and Linux x64. Install the latest stable release for the current user; no administrator access is needed.

### Windows x64

Open PowerShell and run:

```powershell
irm https://github.com/thienty1207/Tyranitar/releases/latest/download/install.ps1 | iex
```

The installer downloads the latest stable Tyrant release and verifies its published SHA-256 digest. If Bun 1.4 or newer is unavailable, it installs Bun for the current user. Open a new terminal, then check the installed version:

```powershell
tyrant --version
```

### Linux x64

Run:

```bash
curl -fsSL https://github.com/thienty1207/Tyranitar/releases/latest/download/install.sh | bash
```

The installer uses a supported Bun already on `PATH` or installs Bun under Tyrant's user state directory. It checks the release digest, installs the locked Tyrant dependencies, and adds Tyrant and Bun to your user `PATH` in `~/.profile`. Open a new terminal, then check:

```bash
tyrant --version
```

The Linux installer requires `curl` or `wget`, `tar`, and `sha256sum`. It supports Linux x64 only.

## Configure a default AI-Memory vault

Open a terminal in the folder you want to use as your AI-Memory vault and run:

```bash
tyrant setup
```

Tyrant initializes AI-Memory for that vault, provisions managed Graphify and AI-Memory runtimes, and makes the folder the default vault for projects initialized afterward. To choose another folder, run `tyrant setup` from that folder. Existing projects keep their saved vault binding.

If a provider runtime cannot be downloaded, setup reports the gap and completes. You can retry provisioning with `tyrant bootstrap` or `tyrant update`; provider availability never blocks prompts or user-directed work.

## Initialize a project

From a project folder, run:

```bash
tyrant init
```

Tyrant binds the project to the default vault, creates a separate AI-Memory project scope, installs supported host adapters and skills, and registers the project so future updates can refresh Tyrant-managed files. Repeat this for each project. Tyrant leaves user-edited managed files in place and reports files it could not safely refresh.

Codex, Claude Code, OpenCode, and DeepSeek Harness can use automatic project integrations. Claude Desktop supports MCP configuration but does not have the same automatic prompt hook. A host may ask you to trust or enable a project integration once.

## Update Tyrant and upstream components

Run:

```bash
tyrant update
```

The updater checks GitHub for the latest stable Tyrant release. It verifies the release asset digest before activation, then refreshes the latest stable AI-Memory and Graphify runtimes, `uv`, and supported skills. It rebuilds host integration bundles and refreshes registered projects where Tyrant still owns the files. If Tyrant itself is already current, `tyrant update` still checks for newer upstream components.

Installed releases include version-pinned snapshots, so a failed upstream download leaves the packaged snapshot available. The command reports refresh gaps for a later retry and does not block the user's prompt.

Check the setup from an initialized project folder:

```bash
tyrant status
tyrant doctor
```

`status` shows the saved vault binding and local adapter state. `doctor` also checks AI-Memory connectivity and Graphify. Neither command prints the AI-Memory bearer token.

## Local state and cleanup

Tyrant stores data for the current user:

- Windows: `%LOCALAPPDATA%\Tyrant\`
- Linux: `${XDG_STATE_HOME:-~/.local/state}/tyrant/`
- Projects: vault bindings, adapter files, and copied skills under each project's `.tyrant/` folder
- Vaults: AI-Memory notes and handoffs in the folder selected with `tyrant setup`

Tyrant's SQLite task history is stored in plaintext local state. Tyrant redacts common credential patterns before persistence, but detection is best-effort; do not put passwords, tokens, or other secrets in task prompts.

Preview task history older than 90 days for the current project:

```bash
tyrant cleanup
```

Delete the previewed records by adding `--execute`. Use `--older-than-days <days>` to choose another age, or `--all` to preview every project's Tyrant task history in the local state database:

```bash
tyrant cleanup --older-than-days 30 --execute
tyrant cleanup --all
tyrant cleanup --all --execute
```

The all-project cleanup is explicit and also has a dry-run preview by default.

## Version 0.1.2 changes

- Linux x64 installer, user-scoped runtime paths, and Linux release archives; Windows x64 remains supported.
- First install checks for Bun and installs it for the current user when it is missing, then installs Tyrant's locked dependencies.
- Install and `tyrant update` refresh the latest stable AI-Memory, Graphify, `uv`, and supported upstream skills with digest and source integrity checks.
- Missing provider context, skill files, or provider setup no longer blocks prompts or user-directed work. Host hook failures continue the prompt and add a warning when possible.
- `tyrant status` reports component versions; `tyrant bootstrap` can retry managed provider runtime setup.
- `tyrant cleanup` previews aged task state before deletion, with current-project and explicit all-project scopes.
- Graphify `graphify-out/` output is excluded locally without changing the project's `.gitignore`.
- Documentation describes the plaintext SQLite task state and the cleanup controls.

For architecture, provider contracts, and the supported host integrations, see [`docs/`](docs/).
