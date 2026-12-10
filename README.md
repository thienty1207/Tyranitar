# Tyrant Engine

Tyrant is a local MCP orchestrator for coding agents. It applies its Matt Pocock inspired workflow, routes specialist skills, and can add project context from AI-Memory and Graphify. Tyrant does not make model requests itself.

## Tyrant 0.1.6

Version 0.1.6 retries interrupted AI-Memory runtime downloads, falls back to PowerShell on Windows, and reports safe network and filesystem error codes. Downloaded runtimes are still verified against the pinned SHA-256 digest.

## Tyrant 0.1.5

Version 0.1.5 fixes Windows installation and upgrade when an existing Tyrant command shim uses Windows line endings. An actually modified shim is still preserved and reported as a conflict.

## Tyrant 0.1.4

Version 0.1.4 fixes Linux AI-Memory installation for upstream archives containing the standard `./` path prefix. Users on 0.1.3 can receive this fix by running `tyrant update`.

Version 0.1.3 hardens task retention, skill evidence, provider deadlines, handoff recovery, updates, secret redaction, release inputs, and routing. See the detailed changes below.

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
tyrant cleanup --all --include-active --older-than-days 90 --execute
```

Cleanup previews by default and removes only tasks older than 90 days that are completed and synced. `--all` selects all projects while keeping the same age and lifecycle safeguards. `--include-active` explicitly opts into deleting old unfinished tasks; add `--execute` to perform any deletion. Expired replay records are pruned separately after seven days and may be reclaimed even when no task qualifies. The replay retention period can be set with `TYRANT_REPLAY_RETENTION_DAYS` (1–365 days).

## Version 0.1.3 changes

- Replay responses have a 1,000-record per-project quota, a 20,000-record global safety cap, and a seven-day retention period. Durable provider-operation identities remain separate from that expiring response cache. Prepare, finish, and explicit memory-sync request IDs are reserved durably; an interrupted provider operation is reported as pending or uncertain so Tyrant does not blindly repeat it. Check the task and provider state before starting a deliberate retry with a new request ID.
- Cleanup keeps unfinished, blocked, unsynced, and unclaimed handoff tasks by default. It rechecks eligibility during deletion and can prune expired replay rows even if no task qualifies.
- Skill-injection evidence is based on complete skill bodies present in the final host context. Omitted skills do not count as injected, and MCP error or malformed responses do not count as successful event writes.
- Graphify refresh is skipped for prompts that do not require code context. Code-context prompts use a source fingerprint, verified graph cache, cross-process refresh lock, and cancellation through provider and runtime setup work. A canceled preflight stops a newly started AI-Memory server. Set `TYRANT_PREFLIGHT_BUDGET_MS` from 1000 to 30000; the default is 5000 milliseconds. A pinned Graphify 0.9.129 benchmark on Linux x64 measured a synthetic 33-file, 14,656-byte project at 826 ms cold p50 / 2,529 ms cold p95 and 227 / 322 ms warm; a synthetic 1,001-file, 460,498-byte project measured 4,537 / 6,068 ms cold and 476 / 513 ms warm. Cold means refresh plus query; warm means verified-cache query. The benchmark used 3 cold and 10 warm runs on an Intel Xeon Platinum 8573C host with 5 logical CPUs and 35.7 GB RAM. The large fixture's cold p95 exceeds the default budget, so first-time code context on a similar project may return a deadline advisory while the prompt remains available. Reproduce with `TYRANT_GRAPHIFY_BIN=<pinned Graphify path> bun run scripts/benchmark-graphify.ts`.
- Re-running `tyrant update` at the current Tyrant version still reconciles managed runtimes, integrations, and registered projects. It prepares a complete sibling release generation, validates refreshed skills and runtime pins, builds integrations, then switches `current.txt` in one atomic replacement. Failed refresh keeps the prior generation active; earlier generations stay on disk so already-running host processes can finish using them.
- AI-Memory proxy results are redacted by sensitive field name as well as common credential patterns, with bounds on depth and output size. Redaction remains best-effort.
- Stable release builds verify committed skill and runtime pins and include an input provenance file instead of fetching floating upstream snapshots during packaging.
- Routing uses clause-scoped rules for negation, mixed intents, read-only requests, security guidance, and full audits.

If an external handoff claim is interrupted or AI-Memory reports `consumed_by_hook` without identifying the receiver, Tyrant preserves the local checkpoint, marks claim status uncertain, and avoids a second claim attempt. The current AI-Memory handoff-list API exposes only open handoffs and does not identify a receiver after a handoff is consumed, so automatic reconciliation is unavailable. After checking the provider, call `tyrant_resolve_memory_handoff` with the provider evidence: choose `claim_confirmed` and identify the local receiver task, or choose `claim_not_consumed` to authorize one new claim attempt. Tyrant records the resolution and rejects mismatched or repeated resolutions; it does not query or infer a receiver the provider cannot identify.

## Version 0.1.2 changes

- Linux x64 installer, user-scoped runtime paths, and Linux release archives; Windows x64 remains supported.
- First install checks for Bun and installs it for the current user when it is missing, then installs Tyrant's locked dependencies.
- Install and `tyrant update` refresh the latest stable AI-Memory, Graphify, `uv`, and supported upstream skills with digest and source integrity checks.
- Missing provider context, skill files, or provider setup no longer blocks prompts or user-directed work. Host hook failures continue the prompt and add a warning when possible.
- `tyrant status` reports component versions; `tyrant bootstrap` can retry managed provider runtime setup.
- `tyrant cleanup` previews aged completed and synced task state before deletion, with current-project and explicit all-project scopes. Active work is retained unless `--include-active` is supplied.
- Graphify `graphify-out/` output is excluded locally without changing the project's `.gitignore`.
- Documentation describes the plaintext SQLite task state and the cleanup controls.

For architecture, provider contracts, and the supported host integrations, see [`docs/`](docs/).
