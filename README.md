# This project is made with AI!
### Because of coding difficulties at my current stage, most of this project is made with ChatGPT.

# WhatsApp Chat Logger
A simple NodeJS program that logs your incoming/received WhatsApp chats, regardless of it being a group, direct-message (contact) or community announcements channel.

## WCL v0 — 0.9.0-beta.1

A local Windows-first logger with independent WhatsApp sessions, a permission-controlled website,
verified daily ZIP archives, recovery, media previews, queued Git synchronization, monitoring,
notifications, and optional archive encryption. It does not forward messages to another platform.

This is a working beta. Real WhatsApp linking and SMTP delivery still require validation with your
accounts. The current WhatsApp dependency tree has 17 unresolved npm advisories (12 high, 5 moderate).
There are no claims of full offline-history recovery or production security certification.

## Start

Requires Node.js 22+, Git, and a browser supported by Puppeteer.

```cmd
setup.cmd
start.cmd
```

Open http://localhost:9064. Sign in as **Administrator** with the initial password **1234567890**
if you have not already chosen a password during setup. The website forces a password change
before any other page is accessible. The initial password cannot be used for LAN login;
make the first change on localhost. Subsequent LAN access uses the configured host and port.
Use a trusted LAN; configure TLS through a local reverse proxy and set `website.secure_cookie = true`
when transporting credentials over HTTPS. Do not expose this server directly to the internet.

Open **WhatsApp accounts**, select **Link account**, and scan its QR in WhatsApp's Linked devices.
The QR also appears in the console. Only link accounts you own or are authorized to access.
Each account has an independent persistent session. Disconnect preserves that session but disables
its automatic reconnect until you select Reconnect. QR codes expire and are never written to logs.

Run `stop.cmd` or `restart.cmd` from another terminal. The launcher waits for pending writes before
exiting and handles explicit restarts. It installs no Windows service. `npm start` also uses the
launcher. For Linux, use `npm ci`, `node . --setup`, then `npm start`; Linux has not been tested.

```cmd
start.cmd --safe-mode
start.cmd --no-whatsapp --no-git
node . --setup
node . --version
node . --help
```

Safe mode permits authenticated configuration and troubleshooting without WhatsApp, automatic
compilation/cleanup, Git, updates or email. `--no-web`, `--no-git`, `--no-whatsapp`, `--normal` and
`--debug` are supported. Direct `node .` runs without the restart supervisor.

## Website

- **Overview:** account status, message counts, archive totals and Git status.
- **Messages:** a chat viewer with SELF/event distinctions, media, text search, account and conversation
  selection, date filtering and optional search across stored compilations. Refreshes every ten seconds.
- **Archives:** native calendar date selection, complete/empty/recovered/snapshot archives, ZIP content
  browsing, safe text/image/audio/video previews, complete archive and individual file downloads.
- **WhatsApp accounts:** linking, QR display, independent disconnect/reconnect and recovery status.
- **File workspace:** upload, download, create, edit and delete files under `system/workspace/`.
  Source code, secrets, sessions and active journals are deliberately outside browser file editing.
- **Monitoring:** system and application CPU, memory, disk space, message rates, uptime and archive
  usage. Operational logs and persisted connection transitions are available through the API/logs.
- **Console & logs:** controlled commands, error/system logs, graceful stop/restart. Input is never
  passed to CMD or PowerShell.
- **Configuration:** validated TOML editing, local backup and generated JSON. Restart after changing
  server settings; console reload is supported for other settings after disconnecting accounts.
- **Users & roles:** multiple roles, case-insensitive aliases, wildcards, direct permissions and
  explicit `!` denials. Denials win. Password hashes are never sent to the browser. Add a `password`
  field when creating/changing a user's password. Saving invalidates active sessions.
- **Updates:** inspect and apply a fast-forward from the explicitly configured trusted remote.
- Dark, Light and System appearances; Dark is the default.

All sensitive endpoints check permissions. Sessions use random tokens, HttpOnly/SameSite cookies,
CSRF tokens and login limits. Changes made directly in `users.yml` are read on the next API request.
At least one enabled full Administrator must remain. Default and FileManager-style permissions can
be combined as in the handoff; downloads require `files.download`, not just `messages.view`.

## Logging and compilation

`latest.log` is flushed JSON Lines. Original messages are never overwritten by edits/deletions.
Supported library events include receipts, reactions, membership/information changes and poll votes.
Replies, mentions, forwards, polls, contact cards and locations preserve available metadata.
Channels retain a separate internal category while using `[GROUP_MESSAGE]` in human-readable logs.
Names, community flags and other metadata depend on what WhatsApp Web exposes.

At midnight MYT, the scheduler compiles the completed day. It catches up after restarts, including
empty days since the persisted logging start date. Recovered old messages and late media/events
produce supplementary `RECOVERED-` archives without rewriting the original daily ZIP.
Manual compilation closes the current period; snapshots leave the active period intact.

```text
help
version
status
stats
compile
compile --snapshot
sync
accounts list
accounts add
accounts disconnect account-aa00
accounts reconnect account-aa00
config validate
config reload
storage status
update check
update install
restart
stop
```

Daily names use the completed date and `2359`; manual names use the actual MYT compilation time:
`08-12-2026-2359-myt_aa00-4821.zip`. The custom counter persists across dates and restarts:
`aa00` … `zz99`, `a-aa01` … `a-zz99`, `b-aa01` … `z-zz99`, `ba-aa01`, etc.

Archives contain `README.md`, `manifest.json`, `records.jsonl`, separate account/conversation folders
with TXT/LOG/MD, and required images/attachments. Media links resolve relative to each nested chat.
Manifests include hashes, counts, dates, account/conversation totals and non-secret system information.
Original messages are counted separately from events and contextual copies of earlier messages.

Compilation jobs and their IDs are persisted before ZIP generation. Every final on-disk archive is
verified before its selected records are removed from active journals. New arrivals stay active.
If generation fails, the source and pending job remain. Recovered archives group by original MYT date.
A private `system/history.jsonl` retains compiled source records for durable deduplication and late-event
context. That history and original media are conservatively retained, even after archive retention.
They consume local storage and are never included in Git synchronization.

Media uses SHA-256 daily deduplication across accounts, a shared `aa000` numbering sequence and date
suffixes to prevent cross-period filename collisions. Original animated formats are retained; PNG
previews are separate files. Optional video/GIF previews use an installed FFmpeg executable configured
in `media.preview.ffmpeg_path`; FFmpeg is not installed automatically. Media failures create a persistent
retry queue with backoff, using the linked client's available history to retry. The library downloads
media before the application can enforce its size cap, so this is not a strict network memory limit.

## Configuration and external services

`config.toml` is the source of truth; validated `config.json` is generated locally. New options are
merged from `config.example.toml` without overwriting existing values. Unknown keys, malformed types
and unsafe limits are rejected. Setup preserves existing personal configuration and users.
The alpha-to-beta local migration retained `system/config-before-beta.toml` and enabled the website.

Git, automatic updates, SMTP, Base64 and encryption default to disabled. Nothing is committed or
pushed just because the application starts.

To use archive synchronization, set `repository.enabled = true` after reviewing your remote and branch.
`sync` uploads verified, non-snapshot local archives. Set `repository.auto_push = true` for automatic
retry. Dirty/staged development changes, outgoing source commits, incoming application changes,
conflicts, changed checksums and oversized files stop synchronization without discarding data.
No automatic stash, reset, force push or unrelated commit is used. Failed pushes leave the persistent
archive queue unsynced and retry without duplicating commits. Imported compilations are discovered
on disk and are not treated as new locally generated uploads. Unreadable encrypted imports require
their corresponding key before previews/search are available.

Git file size defaults to 90 MB. Larger archives stay local and report a synchronization error; they
are not silently dropped or split. The compiler's separate uncompressed memory cap defaults to 256 MB.
Increase that cap or compile smaller manual periods when necessary. Archive creation is memory-bound;
this beta is not intended for arbitrarily large files.

Updates are opt-in. Checks fetch the configured remote. Installation requires a clean working tree
and a fast-forward to the checked head. Application code changes request a supervised restart;
archive/docs/frontend-only changes do not. Dependency updates require the additional
`updates.install_dependencies = true` option. Only enable automatic updates for a remote you trust.

Email is disabled until SMTP host, sender and recipients are configured. Triggers are configurable
and throttling is persisted before sending. No real email was sent during development.

Storage limits apply to completed archives. Zero means unlimited. The default action is `warn`;
optional actions stop the application or delete the oldest eligible locally stored archives. Unsynced
archives are always protected. The directory list is an array of compilation directory names;
`wblist_toggle = true` selects a whitelist and false selects a blacklist. Retention never deletes
sessions, current data, media originals, private history, source, keys or configuration. Local archive
deletion is not committed or pushed to Git. Disk-full failures stop journal writes rather than
continuing after a potentially torn record.

## Encryption and Base64

`encryption.enabled = true` produces `.wclenc` files using AES-256-GCM, random 12-byte nonces,
authenticated headers and 16-byte authentication tags. The binary layout is:
8-byte `WCLENC1` + newline magic, 16-byte ASCII key ID, 12-byte nonce, 16-byte tag, ciphertext.
The encrypted payload is a standard ZIP. A changed header, tag or ciphertext fails authentication.

Keys are random 32-byte files under ignored `system/keys/`. `active.key` selects the key for new
archives; copies named by the SHA-256-derived key ID are retained for old archives. Back up this
key directory separately and securely. Losing those keys makes encrypted archives unreadable.
Changing `active.key` to a new random 32-byte value rotates future encryption; keep all named keys.
Neither keys nor actual configuration/password hashes may be committed.

`encoding.base64.enabled = true` wraps the completed ZIP or encrypted archive in Base64 and adds
`.b64`. These toggles are independent. Base64 provides no confidentiality. Authenticated authorized
archive previews/search transparently decode/decrypt in memory. Active journals and media originals
remain plain local files protected by OS access controls; archive encryption does not encrypt them.

## Validation and operational limits

```cmd
npm test
npm run check
npm run test:browser
npm audit
```

Automated tests use synthetic data and disposable local repositories, not your WhatsApp conversations.
Browser QA uses a temporary workspace and checks forced password change, navigation, archive browsing,
text safety and desktop/phone layouts. `npm run preview` starts that same synthetic workspace when
needed; it never reads your real users, sessions or logs.

WhatsApp Web is unofficial and can change or restrict accounts. The bounded scan cannot guarantee all
missed messages, status/channel history, deletion contents or event types. Some newly encountered chats
may lack names/community classification until metadata is available. Local indexes/history currently
load into memory; very large histories will need a dedicated indexed database. Source/media copies
are retained conservatively for recovery rather than aggressively garbage-collected.

Optional Windows service installation and Windows desktop notifications are not included; portable
operation requires neither. Real WhatsApp pairing, live event coverage, live SMTP and Linux operation
have not been validated. See [DEVELOPMENT.md](DEVELOPMENT.md) for implemented files and test results.
