# Current release — WCL v0.9.0-beta.1

Implemented on 8 December 2026, Asia/Kuala_Lumpur. This extends the foundation below into a working
local application. It is a beta, not a claim of validated live WhatsApp coverage or production security.

## Features and files

New modules:

- `src/compiler/{index,format,encoding}.js`: persistent compilation jobs; custom counters; midnight
  catch-up; complete, empty, recovered and manual/snapshot archives; account/conversation TXT/LOG/MD;
  manifests, hashes and privacy-conscious system information; integrity verification; encryption/Base64;
  restart recovery; late-event context; discovery of imported archives.
- `src/git/index.js`: serialized archive-only synchronization, persistent retry via archive status,
  checksum/size checks, dirty/staged/outgoing-source protection, fast-forward-only updates and explicit
  dependency-install permission. Archive synchronization refuses incoming application updates.
- `src/auth/users.js`: YAML user/role validation, aliases, deny precedence, salted password handling,
  user-specific permissions, administrator preservation and session invalidation.
- `src/website/{index,files}.js`: local HTTP server; sessions, CSRF, rate limits, initial-password LAN
  rejection, permission checks, archive/media/search APIs, restricted file workspace, configuration
  editing, users/roles, console operations and safe file serving.
- `src/monitoring/index.js`: system/application CPU, RAM, disk, rates, uptime, media/error counts and
  persisted connection transitions.
- `src/notifications/index.js`: opt-in SMTP with persistent event throttles and test-injectable transport.
- `src/storage/retention.js`: configurable archive-only limits with unconditional unsynced protection.
- `public/{index.html,app.js,style.css}`: responsive dashboard, messages, archives/calendar/previews,
  accounts/QR, file workspace, monitoring, console/logs, configuration, users/roles, updates and themes.
- `scripts/{preview,browser-check}.js`: isolated synthetic preview and real-browser QA.
- `test/{compiler,website,services}.test.js`: archive/crash, authentication/permissions/LAN and local
  Git/SMTP/retention regression tests.

Updated modules: configuration loader/example (strict validation plus non-destructive default merging),
message store (serialized snapshots/compaction and durable private history), account handling
(authenticated browser QR cache and persistent media retries), media storage (originals plus PNG/optional
FFmpeg previews), lifecycle/supervisor integration, console commands, package metadata/lockfile,
README and the relevant original tests. `.gitignore` was extended only for encrypted archive extensions.
The original README introduction, `.gitkeep` files, arguments reference and Git metadata were preserved.

## Local migration

The existing local config was backed up as `system/config-before-beta.toml`, merged with new options,
and the local website enabled. Existing users/passwords were preserved. Git, automatic uploads,
updates, email, Base64 and encryption remain disabled unless explicitly configured. No real account
was linked, no real conversation was archived, and no project commit/push or real email was made.

## Validation

36 automated tests passed, with no skips, plus syntax checks. Coverage includes:

- Concurrent account/message/media behavior and durable deduplication after restart.
- Best-effort recovery through the library's separate cached-channel and status APIs.
- All custom numbering rollover boundaries, archive media paths and format parity.
- Midnight empty days, recovered dates, late supplements and snapshot behavior.
- Arrivals during compilation, pending-job retry and interrupted post-publication compaction.
- AES-GCM authentication/tamper rejection and independent Base64 wrapping.
- Imported archive discovery and counter advancement.
- Authenticated search/ZIP entry reads, first-login password change, CSRF and session invalidation.
- Default-password rejection through an actual non-loopback interface.
- Alias/permission denials, administrator preservation, protected workspace and filename validation.
- Archive-only pushes to disposable local bare repositories; dirty-source deferral; push retry without
  duplicate commits; refusal of outgoing source commits and incoming application updates.
- Conservative retention and persisted SMTP throttling using a synthetic transport.
- Original-media preservation, PNG generation, journal crash tails, write failures and process locking.

Real-browser QA passed the sign-in/mandatory-password-change flow, all ten application pages, archive
entry browsing, untrusted message text, and desktop/phone layouts. Screenshots are under ignored
`system/qa/`. Synthetic preview workspaces are separate from real configuration and data.

The actual local server returned HTTP 200 on port 9064 in safe mode. Supervisor-driven restart and
graceful stop passed; the test server was then stopped. No real WhatsApp or SMTP connection occurred.

## Decisions and limits

- Version is 0.9.0-beta.1 pending real-account acceptance and dependency/security remediation.
- Daily filenames use the completed date and 2359; manual names use actual compilation time.
- Media keeps the shared daily counter and date-qualified names from the alpha.
- Browser source editing is disabled; uploads/edits use a protected workspace. Configuration and
  user management have separate authorized APIs.
- Manual archives enter the normal synchronization queue; snapshots stay local. Automatic uploads,
  code updates and dependency installation require separate opt-in settings.
- Local retention/deletions never push a Git deletion. Unsynced archives remain protected.
- `.wclenc` defines AES-GCM archives, with optional `.b64` wrapping. Keys and source history stay local.
- Oversized archives remain locally queued with an actionable error; there is no silent splitting,
  forced Git upload, or destructive cleanup. Archive memory use is bounded by configuration.
- Private history and original media are deliberately retained for deduplication/recovery, so the
  archive-retention limit is not a limit on total application disk usage.
- FFmpeg is optional and must be installed/configured for video-frame previews.
- Portable Windows operation is implemented. Optional Windows service installation, desktop
  notifications, live WhatsApp/SMTP and Linux validation are not included in the tested release.
- The unofficial WhatsApp API cannot guarantee all offline messages, deleted content, channels,
  statuses or event categories; coverage depends on what the linked client supplies.
- `npm audit` still reports 17 upstream advisories (12 high, 5 moderate). No unverified major-version
  overrides or forced downgrades were applied. This is a release limitation, not a passing audit.

The earlier alpha report below is retained as historical development context; its "remaining work"
section describes the state before this beta and is superseded by the current report above.

---
# Phase 1 — 0.1.0-alpha.1

Implemented on 8 December 2026 (Asia/Kuala_Lumpur). This phase follows the handoff's initial
foundation and logging priorities. It does not complete the full product specification.

## Files created

- `package.json`, `package-lock.json`: pinned dependencies, scripts, Node requirement and browser install-script approval.
- `index.js`: validated launch arguments and entry point.
- `config.example.toml`, `users.example.yml`: supported configuration and future website user bootstrap.
- `src/config/index.js`: strict TOML validation and generated JSON.
- `src/auth/password.js`: salted scrypt hashing and verification.
- `src/system/{application,setup,logger,time,lock}.js`: lifecycle, initial setup, operational logging, MYT dates and single-writer lock.
- `src/storage/{files,message-store}.js`: atomic writes, runtime directory generation, append-only journal, crash-tail preservation and deduplication.
- `src/whatsapp/{accounts,normalize}.js`: independent LocalAuth sessions, connection controls, bounded recovery, message/event normalization and filtering.
- `src/media/store.js`: original media persistence, SHA-256 daily deduplication, generated names and size checks.
- `src/console/{index,commands}.js`: prompt, internal command dispatch and safe-mode restrictions.
- `scripts/{launcher,control,check}.js`: supervised explicit restarts, graceful control requests and syntax checks.
- `setup.cmd`, `start.cmd`, `stop.cmd`, `restart.cmd`, `install-dependencies.cmd`: portable Windows entry points.
- `test/{helpers,accounts.test,config.test,lifecycle.test,storage.test}.js`: isolated synthetic fixtures and regression tests.
- `DEVELOPMENT.md`: this implementation and verification report.

Setup also generated ignored local `config.toml`, `config.json`, `users.yml`, runtime directories,
`latest.log` (empty) and operational logs. No WhatsApp sessions or real messages were generated.

## Existing files modified

`README.md` was extended, preserving its original introduction. `.gitignore`, compilation placeholders,
`infopages/arguments.md` and existing Git metadata were preserved. No Git commit or push was performed.

## Implemented behavior

Configuration and setup preserve personal files and fail on unsupported settings. The console never
executes shell input. Safe mode prevents account linking or reconnects. Windows launchers support
explicit graceful restart without installing a service. The website remains disabled and absent.

Message originals and subsequent events are separate, flushed records. Durable message IDs and media
content hashes prevent duplicates after reconnect/restart. Old recovered messages use their original
MYT dates. Account sessions and controls are independent. Original media is saved after the message
itself, with successful and failed download events. Crash-tail fragments are retained before repair.

## Validation

All **16 automated tests passed**, JavaScript syntax checks passed, and `git diff --check`
reported no whitespace errors. Git ignore checks confirmed local configuration, users, sessions,
uncompiled logs/media, recovery state, system logs and dependencies are ignored; none are tracked.
After smoke tests, WCL was stopped, both process/startup locks were absent and `latest.log` was empty.

The automated suite covers:

- Concurrent logging, cross-account deduplication boundaries and restart persistence.
- Separate edits/deletions/receipt/reaction records and SELF/category filters.
- Configuration rejection, generated JSON and preservation of existing users/configuration.
- Salted password hashes and initial-password-change flags.
- Simultaneous startup and single-writer lock enforcement.
- MYT date boundaries and date-grouped history recovery.
- Bounded history requests, duplicate history, partial recovery failure and unavailable media retries.
- Independent account disconnect/reconnect and rejection of late callbacks.
- One media download/event for simultaneous delivery of the same message.
- Daily SHA-256 deduplication, filename safety, persistent counters and media size limits.
- Incomplete journal-tail quarantine, valid-tail completion, refusal of interior corruption and write-failure shutdown behavior.
- Safe-mode restrictions, shell-command rejection and shutdown during unscanned QR initialization.
- A real child process honoring a stop request sent during initialization and releasing its process lock.

Additional local smoke checks: first-run setup, safe-mode startup, launcher-driven restart with a changed
PID, graceful stop with process-lock removal, loading the WhatsApp dependency, and launching/closing
managed headless Chrome on `about:blank`. No WhatsApp website was opened. Real QR authentication,
live messages, Windows Service operation and Linux operation have not been tested.

`npm audit` reports 17 unresolved advisories (12 high, 5 moderate) inherited through the pinned
WhatsApp integration. The dependency loads and managed Chrome launches on the installed Node
26.14.0 environment; that is not a security clearance or a live WhatsApp compatibility test.

## Decisions and remaining work

Website, repository integration and email settings default to disabled and cannot be enabled until
implemented. This makes the first phase's limits explicit and avoids exposing an incomplete website.
The future server retains the requested port 9064 and LAN host in the example.

Media uses one shared daily counter across categories and includes a date in filenames. Originals are
kept without generated PNG previews. Runtime directories are root-relative. Automatic services, Git
mutations, dependency updates, data deletion, emails and real-account linking were not enabled.

Next milestones: verified self-contained ZIP compilation and midnight MYT rotation; persistent
compilation/recovery/synchronization queues; custom compilation numbering; safe Git synchronization
and trusted updates; website backend with first-login password change, sessions and role permissions;
archive/search/file-management UI; monitoring; media previews; notifications; storage limits;
Base64/encryption and key management; broader reliability/security testing and dependency remediation.

Until rotation exists, current log/media files intentionally accumulate. The ID index is rebuilt
in memory from retained journals. Recovery is bounded and cannot retrieve data WhatsApp Web does
not expose. New chats may lack names/community flags until chat metadata becomes available. Media
retry depends on a subsequent history delivery; a persistent independent retry queue is future work.

The handoff's unconfirmed product choices remain open: account display names, browser source editing,
automatic `npm ci` on updates, timing of manual archive pushes, themes, propagating archive deletions,
browser QR display, desktop notifications, encrypted archive format/key management, storage-list
semantics and oversized GitHub archives. No decision on those is required to use this first phase.

