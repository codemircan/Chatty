<p align="center"><img src="public/chatty.svg" width="100" alt="Chatty logo"></p>

# Chatty

Chatty is a Windows x64 desktop chat client for Kick built with Tauri 2, Rust and SolidJS. Read multiple channels without signing in, arrange split panels and optionally connect a Kick developer application to send messages.

## Development

Install Rust stable MSVC, Visual Studio C++ Build Tools, Windows SDK, WebView2, Node.js and pnpm. Ensure Cargo is on PATH.

- Install dependencies with `pnpm install --frozen-lockfile`.
- Run with `pnpm tauri dev`.
- Check the frontend with `pnpm build`.
- Run offline tests with `cargo test --manifest-path src-tauri/Cargo.toml --lib`.
- Run the optional network test with `cargo test --manifest-path src-tauri/Cargo.toml --lib kick_history -- --ignored`.
- Build with `pnpm tauri build --debug --no-bundle`.

Enter a Kick channel name or URL. Chatty loads recent history and starts a read-only Centrifugo subscription. Each distinct channel uses one socket and a 1,000-message memory buffer. Closing the last view cancels the stream. History stays in memory unless you enable the local archive.

Live chat indicates subscription acknowledgement, not broadcaster status. Connections retry after disconnects. Messages during outages can be missed. Refresh retrieves recent history. Kick's unofficial endpoints may change.

## Verification

Run pnpm build followed by pnpm exec playwright test for Edge UI tests with simulated Tauri IPC. For live tests, set CHATTY_TEST_CHANNEL to an active channel slug (default blonderabbit) and run cargo test --manifest-path src-tauri/Cargo.toml --lib -- --include-ignored --skip native_popout --skip signed_update_roundtrip. The live tests require chat activity within 45 seconds.

## Tabs and panels

Drag a tab onto another tab to reorder, onto a chat edge to split or into the middle to join a group. The tab menu also offers Split right and Split below to duplicate a view. Duplicate views share the same stream. Drag a divider to resize or double-click it to balance. Merge all panels keeps one tab per channel. Up to 12 panels and 32 distinct channels are supported.

Ctrl+T opens a channel form, Ctrl+W closes a tab, Ctrl+Shift+T reopens a channel and Ctrl+K searches tabs. Ctrl+1 through Ctrl+9 select tabs. Ctrl+Backslash and Ctrl+Shift+Backslash split right and below. The @ button sets the username for mention alerts. Broadcast indicators reflect the last history refresh.

The versioned layout.json file in the application config directory contains channel names, custom labels, pin states, mention username and panel geometry. Chat contents and connection tokens are not saved there.

## Chat appearance

Open the half-circle button in the top toolbar. Emotes, animated images and chat badges can be toggled independently. Reduced motion is respected on first launch. Preferences are persisted in WebView local storage. Disabling rendering does not disable catalog updates.

Kick markers and Kick badges are parsed locally. Global 7TV, BetterTTV and FrankerFaceZ catalogs load in the background along with the 7TV set for the channel owner. A 7TV channel alias takes priority over global 7TV, BTTV and FFZ codes. Chatty does not assume that Kick and Twitch accounts with the same name belong to the same person.

7TV paints and badges are off by default. Enabling them sends batches of public Kick sender IDs for rendered rows to 7TV. Only IDs are used for these profile queries. Gradient and image paints are supported. Advanced compositing and shadows are not implemented.

Rust fetches allowlisted image URLs on demand. The image cache uses up to 16 MiB of encoded bytes in memory and targets 128 MiB on disk with periodic pruning and a seven-day expiry. This does not include decoded WebView textures. Unsupported images fall back to text. The optional provider_assets integration test relies on current public catalogs and the cosmetics selected by the test account.

## Sign in and send messages

Anonymous reading remains available. For personal use, register an application in the Kick developer settings with the exact callback URL below.

    http://localhost:47823/auth/callback

Click Sign in, enter your own developer Client ID and Client secret locally, then select Continue with Kick. Never paste a Kick password or tokens into Chatty. Complete consent in the system browser within three minutes and return to the desktop window. The loopback listener binds only to 127.0.0.1. Chatty requests user:read and chat:write. The app secret and refresh token are stored in Windows Credential Manager. The access token stays in memory. Signing out removes local credentials. For remote revocation, remove the application's access in Kick.

Enter sends the current panel's message. Shift+Enter inserts a newline. Only an accepted response clears the composer. Check chat before retrying uncertain deliveries. Switching tabs or closing a panel discards the current composer draft.

## Optional self-hosted OAuth proxy

The proxy is not deployed by default. Use a trusted operator only. The proxy handles authorization codes, PKCE verifiers, access tokens and refresh tokens. Chat messages go directly to Kick.

1. Register a Kick developer application with the callback above. Supply KICK_CLIENT_ID and KICK_CLIENT_SECRET to the server process through a secret manager or environment variables.
2. Use Node.js 22 or newer. Run node proxy/server.mjs. It binds to 127.0.0.1 on PORT (default 47824). For remote use, publish only POST /token behind an HTTPS reverse proxy with rate limits, request size limits and no body logging. Do not expose the development server directly.
3. Start Chatty with CHATTY_CLIENT_ID and CHATTY_PROXY_URL set. Use the proxy base URL without /token. For local testing the base URL is http://127.0.0.1:47824. Never distribute a shared client secret with the desktop app. Sign out before switching configurations.

Tests use synthetic credentials. Run node --test proxy/server.test.mjs and cargo test --manifest-path src-tauri/Cargo.toml --lib. The vault test creates and removes an isolated temporary Windows credential. Playwright simulates account IPC. None of these tests posts a real message.

## License

See the [GNU Affero General Public License v3](LICENSE).

## Moderator and broadcaster tools

Select a username to open the user card and search the messages retained in the current channel buffer. Select a particular message to make it the target. Deleted messages stay in memory as flagged rows and appear as placeholders.

To moderate, sign out and sign back in with the optional moderation checkbox selected. This adds the Kick scopes `moderation:ban` and `moderation:chat_message:manage`. The drawer verifies the signed-in account against the channel owner ID or the moderator flag returned by the unofficial Kick channel user endpoint. When the role cannot be verified, actions stay disabled. Kick makes the final authorization decision.

- Timeout accepts 1 to 10,080 minutes. The optional reason is limited to 100 characters.
- Delete message, Timeout and Unban take effect immediately. Unban also removes an active timeout. Permanent bans require confirmation.
- A failed or uncertain request is never automatically retried. Check the channel before trying again.

### Local filtering and OBS

Open Channel tools next to Refresh. Enter one literal phrase per line and apply the filter. Matching ignores case and applies to substrings in the raw message. This only changes local display and the overlay. It does not modify the channel on Kick.

Choose Start overlay and paste the copied URL into an OBS Browser Source on the same computer. The transparent page displays the most recent 25 unfiltered, undeleted messages as plain text. No account is required. The HTTP and WebSocket server binds only to 127.0.0.1. Anyone with local access and the URL can read the overlay. Stop overlay to invalidate the URL. Starting it again creates a new URL. Closing the last view for a channel clears its filters and stops its overlay.

Moderation tests use mock HTTP responses. The local overlay test uses a real loopback socket. Browser tests simulate desktop IPC and check rendering independently of OBS.

## Archive and message search

Open **Message archive** in the toolbar to record new live messages across open channels. Recording is off by default. Chatty creates an unencrypted SQLite file at `%LOCALAPPDATA%\app.chatty.desktop\archive.db` on first enable. SQLite is bundled with the app. No database server is needed.

- Retention defaults to 30 days and accepts 1–3,650 days. Saving a shorter period permanently removes expired rows. Cleanup also runs at startup and hourly while the app runs.
- Disabling recording keeps existing entries subject to retention. Initial history pages and messages hidden by a filter at arrival are excluded. A deletion observed by the running client removes the matching archived message. Events missed during disconnects cannot be reconciled automatically.
- Writes use a bounded background queue. If the disk fails or the queue fills, some messages may be missing. The archive indicator checks for errors every 30 seconds.

Press **Ctrl+F** or choose **Search messages**. Select open channels or the archive, enter a literal substring, and optionally specify an exact channel, username and inclusive local dates. Clear the prefilled channel to search across channels. Search ignores case and shows 50 results at a time, newest first. Open-channel results are limited to the current in-memory buffers.

## Separate windows and layouts

Choose **Open in new window** from a tab menu to open an independent chat view. Move it to another monitor using Windows. Up to eight secondary views per channel share the same stream and buffer. Closing a tab leaves its secondary windows running. Closing the main window exits the application. Secondary windows are temporary and do not include a message composer.

Choose **Layouts** in the toolbar. Viewer merges tabs. Moderator adds a mentions panel for the selected chat. Broadcaster adds a second chat slot below the mentions panel. Use the @ button to choose a mention name. Presets do not grant account permissions.

Enter a name in Layouts to save the current workspace in local WebView storage. Select a saved name to restore its channels, tab groups and panel sizes. This replaces the current workspace and can close channels. Layouts contain no chat messages.

For the Windows native window test, run `pnpm build` then `node tests/native.mjs`. It starts a temporary Vite preview on port 1420 and verifies that a hidden WebView2 window attaches to a synthetic Rust channel.

## Reading busy chats

Scroll up to hold the current rows while new messages arrive. Select **Jump to latest** to resume following the stream. Each paused panel retains up to 1,000 additional row references. Messages that have left the channel buffer can no longer reflect later edits or moderation events. **Chat appearance** saves compact spacing and larger text independently on this device.

## Windows release checks

Use Windows x64 with Microsoft Edge, WebView2, Node.js 24 and pnpm 11. Install the prerequisites above and keep port 1420 free.

1. Run `pnpm install --frozen-lockfile`, `pnpm peers check` and `pnpm audit`.
2. Run `pnpm test` for the production frontend build, proxy tests, offline Rust suite, Edge tests and native WebView2 test. The load test submits 100 batches of 50 messages over five seconds through simulated IPC. It checks virtualization, follow mode, scroll position and appearance preferences. The p95 timing measures synchronous callback time, excluding paint and network latency.
3. Run the live checks in **Verification** separately. These require an active Kick channel.
4. Use the signed build instructions below for distributable files. For a development build without update signing, run `pnpm tauri build` followed by `node tests/package.mjs`.

## Automatic updates (Windows x64, from 0.1.1)

The main window checks [the latest stable release](https://github.com/codemircan/Chatty/releases/latest/download/latest.json) on launch and every six hours. Use **Check for updates** in the footer to retry manually. A background failure leaves chat available. Choose **Later** to continue chatting or **Install and restart** after saving drafts. The installer closes all Chatty windows. Version 0.1.0 requires a manual upgrade. A release without latest.json cannot serve automatic updates.

Chatty accepts a newer version only from the matching installer URL in codemircan/Chatty. Tauri verifies the installer against the embedded public key and requires the signature to cover the announced version. Windows publisher trust is a separate Authenticode check. An updater signature alone does not establish a Windows publisher identity.

### Maintainer release procedure

Use PowerShell 7 on Windows, a clean checkout and the authorized signing account. The local updater private key is encrypted with Windows DPAPI (CurrentUser) in `%LOCALAPPDATA%\ChattySigning\chatty.key.dpapi`. Never commit this file or upload a private key with releases. Maintain a separate protected recovery backup before distributing the first update-enabled client. A replacement signing key cannot update existing clients without a migration.

1. Keep package.json, Cargo.toml, Cargo.lock and tauri.conf.json versions in sync. Run `pnpm install --frozen-lockfile`.
2. For a trusted publisher build, run `pnpm release:authenticode YOUR_CERTIFICATE_THUMBPRINT`. This requires a valid code signing certificate and private key in CurrentUser/My, Windows SDK SignTool and timestamp service access. The script verifies both executables and timestamps before signing the update. For updater signatures alone, run `pnpm release:windows`. Plain `pnpm tauri build` does not produce a signed update.
3. Check that the command succeeds. The Rust integration test uses the actual Tauri updater with a loopback server, tests the same version and a simulated older client, verifies the package and rejects a modified installer and a mismatched version. It never launches the installer. To separately exercise SignTool without a publisher certificate, run `pwsh -File tests/authenticode.ps1` on a development build. This uses disposable copies and removes its test certificate.
4. Use only the five files from `src-tauri/target/release/updates-VERSION/` after a successful run. Attach the NSIS installer, its .sig file, chatty.exe, SHA256SUMS.txt and latest.json together to a draft GitHub release tagged vVERSION at the tested commit. Publish it as the latest stable release after testing the installer. Do not rename or re-sign the binaries after staging.
5. Verify the public latest.json endpoint and test upgrading a previous updater-enabled build on a disposable Windows profile. The 0.1.0 verification workflow on the release branch is historical and does not sign new builds.
