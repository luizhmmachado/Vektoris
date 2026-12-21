# Vektoris

Local-first AI coding orchestrator and diff review hub. Vektoris routes a single task
across every major free AI tier (cloud APIs, embedded CLIs and local models), survives
rate limits without losing context, and gates every file mutation behind an explicit
Approve/Deny review.

> **Status: Phase 4 complete.** Phase 1 (monorepo, shared protocol, failover engine),
> Phase 2 (Tauri v2 shell, Rust patch staging, shadow worktree, PTY/OAuth runner, keyring
> storage and review UI), Phase 3 (LAN bridge, QR pairing and Expo Android companion), and
> Phase 4 (persistent SQLite conversation store, unified cloud/CLI/local routing, streaming
> chat UI and phone-side conversation history) are implemented.

## Phase 1 scope

| Deliverable                                                               | Status |
| ------------------------------------------------------------------------- | ------ |
| pnpm + Turborepo monorepo, strict TypeScript                              | Done   |
| `packages/shared-protocol` (Zod schemas + transport contracts)            | Done   |
| 13 curated cloud free-tier provider presets                               | Done   |
| OpenAI-compatible adapter with HTTP 429/402/503/504 classification        | Done   |
| Dynamic OpenRouter `:free` model discovery (`pricing.prompt === "0"`)     | Done   |
| Embedded CLI for OpenCode, Codex and Copilot (OAuth seats)                | Done   |
| Provider health registry with `retryAfter` cooldowns                      | Done   |
| Ordered, reorderable fallback chain                                       | Done   |
| Context Handoff Protocol + history compaction                             | Done   |
| 429/quota cascade failover tests (cloud and CLI)                          | Done   |

## Phase 2 scope

| Deliverable                                                              | Status |
| ------------------------------------------------------------------------ | ------ |
| `crates/vektoris-core` — UI-free Rust core with headless tests            | Done   |
| Unified-diff parser, hunk model and selective apply                      | Done   |
| Patch store with per-hunk approve/deny and path-escape protection        | Done   |
| Git-worktree shadow sandbox (agents never write the real tree)          | Done   |
| Atomic writes with context validation before touching a file             | Done   |
| PTY runner for OpenCode/Codex plus line-streamed process runner          | Done   |
| OS keyring credential storage with headless memory fallback              | Done   |
| Provider-chain configurator (reorder, toggle, model override)            | Done   |
| Tauri v2 commands/events and React review UI matching the Figma frame    | Done   |
| Demo workspace generated as a real git repo with four staged mutations   | Done   |

## Phase 4 scope

| Deliverable                                                                 | Status |
| --------------------------------------------------------------------------- | ------ |
| SQLite conversation store (`sessions`, `messages`, `attempts`, `provider_health`) | Done   |
| Persistent accounts/credentials and per-provider cooldowns across restarts  | Done   |
| One routing chain for cloud APIs, CLI agents and local models               | Done   |
| Streaming chat with provider badges, tool transcript and session selector   | Done   |
| Automatic context handoff with the persisted conversation as the source     | Done   |
| Phone chat history, session switching and prompt dispatch over the LAN bridge | Done   |
| Phone prompts from any network over a free Tailscale/WireGuard mesh           | Done   |
| Launching inside a git repository auto-opens it as the workspace            | Done   |
| In-app tutorial with direct API-key links and custom-provider examples      | Done   |
| Cancel in-flight cloud or CLI runs from the streaming header / command bar   | Done   |
| Cloud HTTP proxied through Rust, with credentials injected from the keyring  | Done   |
| Pairing survives restarts and the phone keeps an offline conversation cache  | Done   |
| Desktop/Android notifications when the selected AI finishes, without paid push | Done |
| Shadow baseline advances after patches are applied, avoiding repeated diffs  | Done   |

## Repository layout

```text
vektoris/
├── apps/
│   └── desktop/
│       ├── src/                   # React + Vite review UI
│       │   ├── components/        # Utility bar, diff review, inspector, drawers
│       │   └── lib/               # Diff parser, review reducer, Tauri bridge, demo
│       └── src-tauri/
│           ├── src/               # Commands, state, provider catalog
│           └── resources/
│               └── providers.json # Generated from the TypeScript presets
├── crates/
│   └── vektoris-core/
│       └── src/
│           ├── diff.rs            # Multi-file unified diff parser + selective apply
│           ├── patch.rs           # PatchStore, hunk decisions, atomic writes
│           ├── worktree.rs        # Shadow worktree create/attach/reset/capture
│           ├── credentials.rs     # Keyring, memory and resilient stores
│           ├── chain.rs           # Failover chain model and validation
│           ├── cli.rs             # CLI specs, piped runner, PTY runner
│           └── demo.rs            # Real demo repository with four mutations
├── packages/
│   ├── shared-protocol/           # Zod schemas shared by desktop + mobile
│   │   └── src/
│   │       ├── diff.ts            # PendingPatch, hunks, approve/deny decisions
│   │       ├── handoff.ts         # HandoffSnapshot, HandoffEvent, packet
│   │       ├── bridge.ts          # BridgeTransport, commands, events, QR pairing
│   │       └── provider.ts        # ProviderStatus, FallbackChainConfig
│   └── core-orchestrator/         # Routing, failover and handoff engine
│       └── src/
│           ├── adapters/          # OpenAI-compatible + OpenRouter discovery
│           ├── cli/               # OpenCode/Codex/Copilot runner interfaces + parsers
│           ├── registry/          # Provider presets (tiers 1–3)
│           ├── errors.ts          # Normalized failures + limit detection
│           ├── fallback-chain.ts  # Ordered, reorderable priority queue
│           ├── health.ts          # Cooldowns and retry-after bookkeeping
│           ├── handoff.ts         # Snapshot builder, renderer, injector
│           └── orchestrator.ts    # Cascade execution + AllProvidersFailedError
├── Cargo.toml                     # Rust workspace (vektoris-core)
├── pnpm-workspace.yaml
├── turbo.json
└── tsconfig.base.json
```

## Quick start

```bash
pnpm install
pnpm build
pnpm test
```

Run only the orchestrator suite or the Rust core:

```bash
pnpm --filter @vektoris/core-orchestrator test
pnpm test:rust
```

### Desktop app

The desktop shell is a Tauri v2 app. It needs the platform webview toolchain
(`libwebkit2gtk-4.1-dev`, `libgtk-3-dev` and `libayatana-appindicator3-dev` on Debian/Ubuntu).

```bash
# Vite UI server (styling work only; Tauri commands are unavailable outside the shell)
pnpm --filter @vektoris/desktop dev

# native shell
pnpm app:dev

# production bundle
pnpm app:build
```

The native shell is the supported runtime. It auto-opens the current directory when that
directory is a git repository; otherwise use **Open workspace**.

### Using the app

1. Open **Gerenciar IAs → Guia** (it opens automatically until a key is configured). It has
   a three-step tutorial, a direct link to the key page of every built-in provider, free-tier
   notes, DeepAI model suggestions, and Claude/OpenAI examples that prefill the custom-provider
   form. Cloudflare asks for the Account ID together with the API token. FreeAI can be
   connected with an API token or through its browser device flow in **Credenciais**.
2. Save each key in **Settings → Credentials**, then enable and reorder the ready providers
   in **Cadeia de IAs**. OpenCode, Codex and Copilot use their own OAuth login from **Runtime**
   instead of an API key. DeepAI keys are stored the same way and sent only by the native Rust
   proxy.
3. The center column opens on **Conversa**. Send a prompt; the orchestrator picks the first
   healthy provider. If it is rate-limited, out of quota, times out or is unavailable, the
   context is handed to the next provider automatically.
4. Every user, assistant and tool message is stored in SQLite. The **Conversa** selector at
   the top switches between persisted chats; **+ Nova** creates one, **Excluir** removes it.
5. Switch to **Revisão** to inspect and approve/deny the unified diff produced by a cloud
   tool call or by a CLI agent running in the shadow worktree.
6. **Settings → Runtime** starts the bridge and shows the pairing QR for the phone app; the
   same QR works on the home Wi-Fi and, with Tailscale installed, from any other network.

Persistent data lives under the platform data directory (`~/.local/share/vektoris/` on
Linux): `vektoris.db` is the conversation/attempt/health store and `recent-workspaces.json`
keeps the workspace history.

Saved API keys live in `credentials.vault`, an encrypted file in that same folder, so
uninstalling or reinstalling the app — or switching between the AppImage and the `.deb` —
never asks for the keys again. A plaintext backup (`backup/vektoris-credentials.json`) can be
exported and re-imported from **Settings → Credentials** to move the keys to another
machine; the vault itself is bound to the machine that created it. Secrets from older
builds (OS keyring / session memory) are copied into the vault once at startup.

Rust crates are validated without building Tauri:

```bash
cargo test -p vektoris-core
```

## Phase 2 architecture

### Rust core (`crates/vektoris-core`)

The core is intentionally UI-free and has no Tauri dependency. It can be tested on a
headless machine.

- **`diff`** parses multi-file unified diffs, tracks old/new line numbers, marks added,
  modified, deleted and renamed files, records `\ No newline at end of file`, and applies
  a chosen subset of hunks. Hunks are processed bottom-up with offsets so applying only
  the second hunk still lands on the right line.
- **`patch`** turns a parsed diff into `PatchRecord`s. Each hunk starts `pending`; the
  patch becomes `approved` only when every hunk is approved (or explicitly approved as a
  whole) and `denied` only when every hunk is denied. Applying validates file context,
  refuses absolute paths and `..` escapes, writes through a temporary file and renames it
  atomically.
- **`worktree`** creates `git worktree add --detach` sandboxes. Agents run against the
  shadow tree; `capture_diff` adds intent-to-add entries, captures untracked files and
  clears the index so the shadow tree is left exactly as the agent wrote it.
- **`credentials`** exposes a `CredentialStore` trait with three implementations:
  OS keyring, in-memory, and a resilient store that tries the keyring and falls back to
  memory when no Secret Service is reachable. Secrets are never returned to the frontend.
- **`chain`** mirrors the TypeScript fallback order, validates duplicate/empty/all-disabled
  chains, and supports reorder, toggle, model override and merge of newly added providers.
- **`cli`** builds OpenCode/Codex/Copilot run and login specs, streams piped output, exposes a
  `PtyControl` handle for interactive OAuth flows (write to stdin, kill the process).

### Tauri shell (`apps/desktop/src-tauri`)

Commands:

| Command             | Purpose                                                           |
| ------------------- | ----------------------------------------------------------------- |
| `bootstrap`         | Seeds the demo workspace on first launch and returns full UI state |
| `reset_demo`        | Rebuilds the demo repository and restages four mutations           |
| `open_workspace`    | Opens a real repo and attaches a fresh shadow worktree             |
| `decide_hunk`       | Approve, deny or reset one hunk                                    |
| `decide_patch`      | Approve, deny or reset a whole file                                |
| `apply_patch`       | Writes approved hunks to the real workspace atomically             |
| `apply_all`         | Applies every patch with approved hunks                            |
| `save_chain`        | Validates and persists the provider order to `chain.json`          |
| `save_credential`   | Writes a secret to the portable `credentials.vault`              |
| `export_credentials` / `import_credentials` | Writes or restores the plaintext backup            |
| `open_data_dir`     | Reveals the data folder so the vault can be backed up              |
| `run_cli_task`      | Resets the shadow tree and runs a CLI agent inside a PTY           |
| `start_auth_flow`   | Runs the provider's OAuth/device login inside a PTY                |
| `open_external`     | Opens an http(s) API-key/docs page in the default browser          |
| `send_process_input`| Writes keystrokes to a running PTY (OAuth codes, confirmations)    |
| `cancel_process`    | Kills a running agent or login process                             |

Events: `vektoris://patches`, `vektoris://timeline`, `vektoris://status`,
`vektoris://agent-output` and `vektoris://toast`.

Provider metadata is generated from the TypeScript presets, not duplicated:

```bash
pnpm providers:export   # writes apps/desktop/src-tauri/resources/providers.json
```

The file is embedded into the Rust binary with `include_str!`, so the shell and the
orchestrator always expose the same 13 free cloud routes and the same CLI definitions.

Every preset ships a curated `models` list, so the chain tab shows the same clickable
model options for all providers, not only DeepAI Code. The text field stays available for
an exact model name outside the catalog, and "Usar padrão do provedor" clears the override.

Chain order is authoritative: the first enabled provider with a credential answers the
prompt. A provider that fails once stays in the chain for a single immediate retry, so a
transient 5xx/429 never silently routes the task to OpenRouter or another lower entry; the
cooldown only starts when the same provider fails again (or when the endpoint itself sends
a long `Retry-After`).

### Review UI (`apps/desktop/src`)

The screen follows the Figma desktop frame:

- **Utility bar** — workspace path, branch, live route, free-key count and context usage.
- **Conversation** — persistent chat with session selector, streaming assistant bubble,
  provider badges and a collapsible tool transcript.
- **Staged changes** — every pending file mutation with additions/deletions and status.
- **Agent telemetry** — handoffs, resumed sessions and staged mutations.
- **Diff review** — split/unified views, per-hunk approve/deny, Deny, Request Edit and
  Approve & Write. `Esc` denies, `⌘↵` approves and writes, `↑↓`/`j k` move between files.
- **Governance inspector** — active decision, review scope, provider session, write policy
  and shortcuts.
- **Command bar** — follow-up prompt with routing mode and PTY terminal drawer.
- **Configuration drawer** — reorder/toggle the failover chain, store API keys, start
  OAuth flows.

## Current limitations

- Native Tauri compilation requires webview system libraries. The Rust core and the
  frontend are validated independently; the native shell should be built on a workstation
  with the Tauri prerequisites installed.
- The vault is encrypted with a key derived from a random salt in `vault.salt`. It survives
  reinstalls of the app but not the deletion of the data folder; `vault.salt` and
  `credentials.vault` must be kept together. A vault copied to another machine is refused
  (and reported in the timeline) instead of being silently reset.
- Headless or containerized sessions no longer lose credentials: the vault is a plain file,
  and the OS keyring is only read once to adopt secrets saved by older builds.
- The phone companion is validated on Android; iOS goes through the browser build of the
  same app, which needs no install but also no background notifications (iOS cannot run the
  Android foreground service).
- The Tauri CSP is still permissive. The app loads only local assets, but the policy should
  be tightened before any remote web content is embedded.
- The LAN pairing token is persisted in `bridge-token` (mode `0600`) so a phone can
  reconnect after a restart. Delete that file while the desktop is closed to rotate it.
- The Android release APK sets `android:usesCleartextTraffic="true"` because the bridge is
  reached over `ws://` on the LAN or a WireGuard tailnet. A public tunnel should serve
  `wss://`; the token in the pairing payload is the only authentication the bridge has.

## Phase 3 — LAN companion

The desktop starts an Axum bridge on `0.0.0.0:47921` (or `VEKTORIS_BRIDGE_PORT`) with:

- `GET /` — the companion web build, so an iPhone or iPad opens `http://<desktop>:47921`
  and pairs with one tap, over the same LAN or tailnet route as the APK;
- `GET /api/pair` — returns the persisted session token, workspace metadata, WebSocket URL
  and an SVG QR code payload;
- `GET /ws?sessionToken=…` — authenticated WebSocket carrying `server_hello`, timeline,
  status and patch events;
- prompt dispatch from Android directly into the active (or selected) persisted chat;
- `request_chat` / `chat_history` / `chat_message` events so the phone renders the same
  conversation history as the desktop;
- patch approval/denial and `approve_all` commands with the same governance gate used by
  the desktop UI;
- pairing payloads that carry the LAN address plus Tailscale/tunnel alternates, and a
  companion that walks that list and reconnects on its own when the network changes.

`packages/shared-protocol` contains the transport-neutral `BridgeTransport` contract and
the reusable `LanWebSocketTransport`. `apps/mobile` is an Expo SDK 52 Android companion
with QR scanning, chat history, prompt dispatch and mobile Approve/Deny controls. The bridge
does not expose credentials; pairing uses a persistent session token whose payload
advertises a 30-day expiry. The phone stores the pairing payload plus chat/session/patch
snapshots in AsyncStorage, reconnects automatically on launch, and keeps the conversation
visible read-only while offline.

### The same companion in a browser

`apps/mobile` also exports to the web (`pnpm --filter @vektoris/mobile web:build`, output in
`dist-web`). The release bundles that folder as `web/` and the bridge serves it, so on an
iPhone or iPad the companion is a URL instead of an install: no App Store, no signing, no
second server, and no mixed-content problem — the page and the WebSocket share the
`http://<desktop>:47921` origin. Storage falls back to `localStorage`, and the pairing QR is
read from a photo with a bundled decoder because Safari has no Barcode Detection API.

Where the browser cannot match the APK, both sides say so instead of failing silently: the
site shows a banner pointing at the Android release, and the runtime tab states that
background notifications need the APK and that the site is the iPhone/iPad option.

## Conclusão da IA e notificações

Every final assistant message (non-empty content and no pending tool calls) emits an
OS notification. The desktop listens to the Tauri `vektoris://chat` event and uses the
local Tauri notification plugin; it does not need a browser tab or a push subscription.

The Android companion uses a local foreground service (`remoteMessaging` type) inside
the installed APK. It subscribes directly to the same authenticated LAN WebSocket used by
the chat, reconnects with backoff, survives the app being swiped away, and resumes after a
phone reboot or a desktop restart. Completion notifications are created with Android's
`NotificationManager`; there is no Firebase, Expo push, OneSignal or paid notification
service. The phone suppresses the banner while the app is visible, and the toggle above the
chat can disable both the service and the notifications. Android 13+ asks for the
`POST_NOTIFICATIONS` runtime permission when notifications are first enabled.

The phone must be able to reach the desktop bridge: the home LAN or any private network the
desktop joins (Tailscale, WireGuard, a tunnel — see below). If the desktop is offline, the
service shows a reconnecting foreground notification and retries until the bridge returns.
Expo Go cannot load the custom native module; background notifications require the Android
APK produced by the release workflow.

## Remote access from anywhere (free)

The bridge used to advertise only the home LAN address, so the phone could not reach it over
mobile data. The pairing payload now carries every reachable route and the companion tries
them in order, keeping the first that answers:

- the LAN address (`192.168.x.y:47921`) when both devices share the Wi-Fi;
- a Tailscale address (`100.x.y.z`), detected automatically on the desktop;
- any extra host from `VEKTORIS_BRIDGE_HOSTS` (comma separated `host`, `host:port` or
  `ws://`/`wss://` base URL) for a tunnel or reverse proxy.

The last working route is remembered and tried first, so leaving or returning home does not
require a new QR scan; the app also retries with backoff when the desktop sleeps.

### Tailscale (free, recommended)

[Tailscale](https://tailscale.com/) is a WireGuard mesh: every device gets a stable private
address and can reach the others from any network. The Personal plan is free (3 users and
100 devices at the time of writing), with no port forwarding, public IP or paid relay.

1. Create a free account at <https://login.tailscale.com/start>.
2. Install Tailscale on the desktop, sign in and keep the tailnet up.
3. Install Tailscale on the Android phone from the Play Store, sign in with the same account
   and enable the VPN.
4. Reopen Vektoris → **Settings → Runtime** and rescan the QR (or paste the payload shown
   under it). The phone shows the live route under the header (`conectado via …`).

The same steps are available in the app: **Settings → Runtime → "Usar o celular fora de
casa (Tailscale, grátis)"**, with buttons to create the account and download the client.

Nothing is published to the internet: WireGuard encrypts the tailnet hop and the bridge
token never leaves it. The desktop must be awake and Tailscale running on both sides.
Android allows a single active VPN; if another VPN is connected, Tailscale cannot route the
phone to the desktop.

### Alternatives

- **Cloudflare Tunnel / ngrok (free tiers)** expose the bridge through a public `wss://`
  URL. Export it before starting Vektoris, e.g.
  `VEKTORIS_BRIDGE_HOSTS=wss://vektoris.example.com`, and pair with a payload that lists the
  tunnel URL in `hosts`. Quick tunnels rotate their hostname on every restart (the saved
  pairing breaks) and put the bridge, guarded by the session token, on the public internet.
- **Router port forwarding + DDNS** is free but usually blocked by CGNAT, needs a stable
  name and publishes port 47921 to the internet. The bridge authenticates with a bearer token
  in the URL, so this is the riskiest option.
- **A hosted relay** (Cloudflare Durable Objects, Supabase Realtime, a VPS) removes the VPN
  requirement but needs a server component, an account and a way to keep the desktop's
  outbound socket open. It is not implemented; `BridgeTransport` already allows a future
  `CloudRelayTransport`.

## Provider pool

Thirteen curated cloud free-tier routes are shipped:

| Tier | Provider                | Default model                         | Credential                                       |
| ---- | ----------------------- | ------------------------------------- | ------------------------------------------------ |
| 1    | OpenRouter Free Router  | `openrouter/free`                     | `OPENROUTER_API_KEY`                             |
| 1    | FreeAI Router           | `auto/coding:free`                    | `FREEAI_API_KEY`                             |
| 1    | GitHub Models           | `gpt-4o-mini`                         | `GITHUB_MODELS_TOKEN` / `GITHUB_TOKEN`           |
| 1    | Hugging Face Serverless | `Qwen/Qwen2.5-Coder-32B-Instruct`     | `HF_TOKEN`                                       |
| 2    | DeepAI Code             | `glm-5.3-flash`                       | `DEEPAI_API_KEY`                                 |
| 2    | Google AI Studio        | `gemini-3.5-flash`                    | `GEMINI_API_KEY`                                 |
| 2    | Cerebras                | `gpt-oss-120b`                        | `CEREBRAS_API_KEY`                               |
| 2    | Groq                    | `llama-3.3-70b-versatile`             | `GROQ_API_KEY`                                   |
| 2    | NVIDIA NIM              | `qwen/qwen2.5-coder-32b-instruct`     | `NVIDIA_API_KEY`                                 |
| 2    | Mistral Experiment      | `codestral-latest`                    | `MISTRAL_API_KEY`                                |
| 2    | Cloudflare Workers AI   | `@cf/qwen/qwen2.5-coder-32b-instruct` | `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` |
| 2    | Cohere Trial            | `command-a-03-2025`                   | `COHERE_API_KEY`                                 |
| 2    | DeepSeek Direct         | `deepseek-chat`                       | `DEEPSEEK_API_KEY`                               |

DeepAI Code uses the native `POST /deepai_code/chat/completions` endpoint with the
`Api-Key: <key>` header (not `Authorization: Bearer`). The curated model list includes the
free `glm-5.3-flash`, `deepseek-v4.1-flash`, `claude-haiku-5-5`, `qwen-3.8-flash` and the paid
`claude-opus-5-5`. Model IDs autocomplete in **Cadeia de IAs** and can be overridden per
entry.

FreeAI Router also supports a browser device flow that stores the `fai_...` token in the
local credentials vault, and accepts the same token manually as `FREEAI_API_KEY`.

Optional extras (not counted in the thirteen): SambaNova and Together AI free-credit pools.

Tier 3 adds the embedded CLIs and local/paid targets:

- **OpenCode CLI** — `opencode run --format json`, using OpenCode Zen free models or any
  provider already configured in OpenCode. No account/API key required.
- **Codex CLI** — `codex exec --json`, authenticated through a free ChatGPT account with
  `codex login --device-auth` (no `OPENAI_API_KEY`).
- **GitHub Copilot CLI** — `copilot -p --output-format json`, using the Copilot seat you
  already pay for (Student, Pro, Business or Enterprise) through `copilot login --device-code`.
  Needs Node 22+ and `npm install -g @github/copilot`; `COPILOT_GITHUB_TOKEN`, `GH_TOKEN` or
  `GITHUB_TOKEN` skip the browser login. No API key and no separate billing.
- **Ollama** — `http://localhost:11434/v1`, no key.
- **OpenAI / custom OpenAI-compatible endpoint** — explicit paid fallbacks.

CLI binaries are resolved from the desktop session `PATH`, the login shell `PATH` and the
usual user-level install directories (`~/.opencode/bin`, `~/.local/bin`, `~/.bun/bin`,
nvm/fnm node bins, Homebrew), so a GUI launch finds CLIs installed from a terminal.
Override the lookup with `VEKTORIS_OPENCODE_BIN` / `VEKTORIS_CODEX_BIN` /
`VEKTORIS_COPILOT_BIN`.

Default priority chain:

```text
OpenRouter → FreeAI Router → DeepAI Code → Google AI Studio → Cerebras → Groq → GitHub Models
→ OpenCode CLI → Codex CLI → GitHub Copilot CLI → NVIDIA NIM → Mistral
→ Cloudflare Workers AI → Paid OpenAI → Ollama
```

The chain is user-reorderable at runtime (`FallbackChain.move`, `.reorder`, `.add`,
`.remove`).

## Failover and context handoff

```ts
import {
  FallbackChain,
  HandoffEngine,
  Orchestrator,
  createAdapterFromPreset,
  getPreset,
} from '@vektoris/core-orchestrator';

const orchestrator = new Orchestrator({
  chain: new FallbackChain(),
  adapters: [
    createAdapterFromPreset(getPreset('openrouter')!),
    createAdapterFromPreset(getPreset('google-ai-studio')!),
  ],
  handoff: new HandoffEngine(),
});

const result = await orchestrator.run({
  taskId: 'task_42',
  goal: 'Fix the login redirect loop',
  constraints: ['Do not change public APIs'],
  messages: [{ role: 'user', content: 'Fix the login redirect loop' }],
  repository: {
    workspaceName: 'my-app',
    rootPath: '/workspace/my-app',
    branch: 'fix/login-loop',
    fileTree: ['src/auth.ts', 'src/routes/login.tsx'],
  },
  pendingInstructions: ['Run the auth tests'],
});
```

On HTTP 429/402/503/504, a timeout, or a CLI quota message, the orchestrator:

1. normalizes the failure (`ProviderFailure`);
2. records a cooldown in `ProviderHealthRegistry` (honoring `Retry-After`);
3. serializes goal, constraints, repository tree, pending patches, compacted history and
   pending instructions into a `HandoffSnapshot`;
4. injects that snapshot into the next healthy provider's system prompt (or CLI prompt);
5. emits a visible `HandoffEvent` with `fromProviderId`, `toProviderId` and reason;
6. resumes without restarting the task. If all targets fail, it throws
   `AllProvidersFailedError` carrying every attempt and the final snapshot.

## Tests

The suite validates the required failure cascade:

- `test/failover.test.ts` — 429 → quota exhaustion → success, verifying the handoff
  prompt contains objective, constraints, staged diff and history.
- `test/exhaustion.test.ts` — all-provider exhaustion, skip logic, cooldown recovery.
- `test/adapter.test.ts` — request/response mapping and HTTP 402/429/503/504/401 handling.
- `test/openrouter.test.ts` — dynamic free-model filtering and catalog errors.
- `test/cli.test.ts` — OpenCode/Codex/Copilot invocation specs, NDJSON parsing and CLI quota
  handoff into the next cloud provider.
- `test/handoff.test.ts` — compaction, snapshot serialization and prompt injection.
- `test/presets.test.ts` — all 11 presets, chain resolution and adapter factory.
- `apps/desktop/src/lib/cloud.test.ts` — end-to-end `runAgentTask`: 429 → next provider,
  workspace tool execution/persistence, CLI completion handling and user cancellation.
- `packages/shared-protocol/test/protocol.test.ts` — patch, handoff, bridge, chat,
  pairing and command-authorisation schemas.
- `apps/desktop/src-tauri/src/consent.rs` — the command list, argument validation,
  one-answer-per-request bookkeeping and a missing binary reported instead of panicking.
- `apps/desktop/src-tauri/src/mcp.rs` — endpoint validation, default naming and the
  project/device split of the MCP server files.
- `crates/vektoris-core/src/session.rs` — SQLite session-store tests for message
  ordering, title generation, provider health and attempt records.

## Running commands and MCP servers

Two ways for the model to reach outside the chat, both configured in
`Gerenciar IAs → Computador`:

- **Commands.** The model may *ask* to run one entry of a closed list — `git status`,
  `git diff --stat`, `git log --oneline -10`, `pnpm test`, `pnpm run <script>`,
  `npx tsc --noEmit`, `cargo test`. There is no free shell: Rust builds the command
  line from the tool id, so what the model sends never becomes shell syntax. Every
  request waits for a person: the prompt box in the window turns into the question
  (type `s` to authorise, anything else refuses and becomes the next prompt), and a
  paired phone gets a card with the exact command line. The phone answers with the
  request id only, the desktop keeps the payload, a replayed answer is refused, and
  a request nobody answers within two minutes never runs.
- **MCP servers.** Add any Model Context Protocol endpoint that speaks JSON-RPC 2.0
  over HTTP (`tools/list`, `tools/call`), with an optional bearer token. Vektoris
  calls it once before saving, then offers every tool it advertises to the model
  under a namespaced name (`mcp_<server>__<tool>`). MCP tools only return
  information, so they answer directly instead of waiting for an approval. New
  servers are written to `.vektoris/mcp.json` of the open project; endpoints and
  tokens that belong to the machine live in `mcp-device.json` next to the app data.
  A broken server is skipped, never fatal.

## Security notes

- Credentials live in the OS keyring. `bootstrap` only reports `configured: true/false`;
  cloud requests leave the webview with `__vektoris_keyring__` / `__vektoris_account__`
  sentinels, and Rust replaces them while proxying the request. The secret never enters
  JavaScript, and provider CORS rules no longer apply.
- The Rust proxy streams response chunks over a Tauri channel and supports cancellation;
  mobile pairing uses a `0600` token file and stores only non-secret workspace metadata plus
  the conversation cache in AsyncStorage.
- CLI agents run inside a temporary `git worktree`. Every disk mutation becomes a
  `PendingPatch`; nothing reaches the real workspace until a hunk or file is approved.
- Patch application refuses absolute paths and `..` traversal, validates the original
  context, and writes through an atomic rename so a failed apply leaves the file untouched.
- The Tauri CSP is currently disabled; the app loads only local assets, and it must be
  tightened before loading any remote web content.
- The handoff snapshot is sanitized/size-bounded (history and diff truncation) and
  contains no credentials.

## Updates and release signing

The desktop can tell the user a newer Vektoris exists (`Gerenciar IAs → Runtime →
Atualizações`), and the phone compares its own version with the one the desktop reports in
the pairing handshake, warning to update whichever side is older. Nothing on the phone
installs anything: the iPhone/iPad app is the site the desktop serves, so it always runs the
desktop's version.

An update is only installed when its signature verifies against the public key the build was
compiled with. A build without `VEKTORIS_UPDATER_PUBKEY` (or with a different key) still
checks the endpoint and reports the version it finds, but never accepts a download — the
fail-safe for builds made from source.

Releases publish three extra files next to the installers: `latest.json`, the manifest the
app fetches, and one `<installer>.sig` per bundle, which is what makes a hand download
verifiable. The signing key is an ed25519 minisign secret; enabling this on a fork needs:

- `VEKTORIS_UPDATER_ENABLED` (repository variable) — `true` turns the whole path on;
  anything else builds plain packages that never install an update.
- `VEKTORIS_UPDATER_KEY` (secret) — the secret key, in the format `tauri signer generate`
  prints or an unencrypted PEM `PRIVATE KEY` (CI has no way to type a password).
- `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (secrets) — the same
  key as Tauri expects it, so `tauri build` signs each bundle.
- `VEKTORIS_UPDATER_ENDPOINT` (secret) — base URL of the release downloads, for instance
  `https://github.com/<owner>/<repo>/releases/download`.

Locally, `UPDATER_KEY=<key> node scripts/minisign.mjs --pubkey` prints the public key to
build with, and `node scripts/sign-updater.mjs` writes and signs `latest.json` from the
bundles in `target/release/bundle`. Never commit a key: losing the private key means
installed apps can no longer verify an update.

## Roadmap
- ~~**Phase 1:** monorepo, shared protocol, failover and handoff engine.~~ Done.
- ~~**Phase 2:** Tauri v2 shell, Rust patch staging, git-worktree shadow sandbox,
  PTY/OAuth runner, keyring + chain configurator UI, diff review screen.~~ Done.
- ~~**Phase 3:** Axum LAN WebSocket server, QR pairing, Expo Android companion with live
  feed and mobile Approve/Deny.~~ Done — the same app also ships as a browser build served by
  the bridge, which is the iOS path.
- ~~**Phase 4:** persistent SQLite conversations/health, unified cloud+CLI routing and chat
  UIs on desktop and phone.~~ Done.
- ~~**Phase 5:** Rust cloud HTTP proxy with keyring-injected secrets, cancellation of
  in-flight cloud/CLI runs, persistent mobile pairing and offline cache.~~ Done.
- **Phase 6 (next):** CSP hardening, a pairing-token rotation UI, and background delivery
  for the iPhone site (iOS needs a native build or Web Push, which requires a server).
