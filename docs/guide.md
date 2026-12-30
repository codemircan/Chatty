# Chatty guide

[Back to the README](../README.md) · [Download Chatty](https://github.com/codemircan/Chatty/releases/latest)

## Opening a channel

Enter a Kick channel name or URL. Chatty loads recent history and starts a read-only Centrifugo subscription. Each distinct channel uses one socket and a 1,000-message memory buffer. Closing the last view cancels the stream. History stays in memory unless you enable the local archive.

A pinned message appears above the chat, including in a detached window. The header identifies who pinned it when Kick provides that information. The body shows the original author, links and emotes. Click the header to collapse or expand it locally. A replacement opens automatically. Removing or deleting a pin clears the card. Local filters and ignored users apply.

Click the signal bars beside the channel name to see the last server signal, last chat event, interruption count and recovered messages. All panels in a visible window share one local status check every five seconds. Checks resume when you restore the window. A green signal means the chat subscription is active. Amber can indicate connection setup, a retry, a 45-second delay in server frames or a possible gap in recovered history. A red signal indicates a connection error. Gray means diagnostics are unavailable. Heartbeats count even in a quiet channel. Broadcast status is shown separately. After a disconnect Chatty subscribes again, then checks one page of recent history with a five-second timeout. It merges newer messages by ID in timestamp order without replaying alerts. A timer gap of at least 12 seconds (for example, after Windows sleep) also triggers a fresh connection. Long outages can leave gaps. Refresh retrieves recent history. Kick's unofficial endpoints may change.

### Connection diagnostics

Open **Settings → Diagnostics → Show connections**. While open, this view updates every five seconds. It shows per-channel session counts, the last live message or deletion time, the last interruption and whether recent history overlapped the buffer. A missing overlap means completeness could not be verified. The counters reset when the last view of a channel closes. Diagnostics contain no message content, credentials or socket tokens.

## Tabs and panels

Drag a tab onto another tab to reorder, onto a chat edge to split or into the middle to join a group. The tab menu also offers Split right and Split below to duplicate a view. Duplicate views share the same stream. Drag a divider to resize or double-click it to balance. Merge all panels keeps one tab per channel. Up to 12 panels and 32 distinct channels are supported.

Ctrl+T opens a channel form, Ctrl+W closes a tab, Ctrl+Shift+T reopens a channel and Ctrl+K searches tabs. Ctrl+1 through Ctrl+9 select tabs. Ctrl+Backslash and Ctrl+Shift+Backslash split right and below. The @ button sets the username for mention alerts. Broadcast indicators reflect the latest channel or stream information refresh.

The versioned layout.json file in the application config directory contains channel names, custom labels, pin states, mention username and panel geometry. Chat contents and connection tokens are not saved there.

## Separate windows and layouts

Choose **Open in new window** from a tab menu to open an independent chat view. Move it to another monitor using Windows. Up to eight secondary views per channel share the same stream and buffer. Closing a tab leaves its secondary windows running. Closing the main window exits the application. Secondary windows share the signed-in account and have independent, temporary drafts.

Choose **Layouts** in the toolbar. Viewer merges tabs. Moderator adds a mentions panel for the selected chat. Broadcaster adds a second chat slot below the mentions panel. Use the @ button to choose a mention name. Presets do not grant account permissions.

Enter a name in Layouts to save the current workspace in local WebView storage. Select a saved name to restore its channels, tab groups and panel sizes. This replaces the current workspace and can close channels. Layouts contain no chat messages.

## Reading busy chats

Minimizing a window or hiding it in the tray pauses chat rendering and releases image URLs for that window. Subscriptions, enabled notifications and archiving continue. Restoring the window resumes rendering from the current buffer. A visible window continues to update when another app has focus.

Scroll up to hold the current rows while new messages arrive. Select **Jump to latest** to resume following the stream. Each paused panel retains up to 1,000 additional row references. Messages that have left the channel buffer can no longer reflect later edits or moderation events. **Settings → Chat** saves compact spacing and larger text independently on this device.

## Settings

Select the sliders in the top toolbar or press **Ctrl + ,**. Search by setting or category. Channel shortcuts open the tools for the active tab. Press **Escape** to close Settings.

Under **Appearance**, choose **Dark** (default), **Light** or **System**. System tracks the Windows app theme. Open chat windows share these preferences.

**Advanced** exports a v2 JSON backup covering theme, palette, font and size, line spacing, accent and link colors, chat density, row styles, username colors, clock, timestamps, emotes, hidden badges and link preferences. Importing a v1 backup preserves newer appearance options. Windows integration and notification settings are excluded. Import and reset require confirmation. Check enabled options before applying a file, especially those that contact other sites. Accounts, channel rules, commands, layouts, drafts and archives are excluded.

### Choosing emotes

When signed in, click the smile button or type a colon followed by an emote name. Choose with the arrow keys and Tab or Enter. Kick selections insert an emote marker. Third-party selections insert the provider's text code. Only compatible clients render these codes as images. **SUB** marks subscriber emotes and Kick decides eligibility.

Filter by channel or provider. Right-click a tile or use the star in its preview to save a favorite. You can also right-click an image in chat. Favorites and recent selections are shared locally and only show items in the current catalog. Hover over chat emotes to enlarge them. **Settings → Emotes & Badges** adjusts their size from 20 to 56 pixels. A 7TV overlay emote follows its base emote in the message.

### Chat appearance

Emotes, animated images and chat badges can be toggled independently. In split view, animations play in the focused chat. Other panes show still frames and continue receiving messages. Select a different pane to move animation playback there. Detached windows have their own focus. Reduced motion is respected on first launch. Preferences are persisted in WebView local storage. Disabling rendering does not disable catalog updates.

Kick markers and Kick badges are parsed locally. Global 7TV, BetterTTV and FrankerFaceZ catalogs load in the background along with the 7TV set for the channel owner. A 7TV channel alias takes priority over global 7TV, BTTV and FFZ codes. Chatty does not assume that Kick and Twitch accounts with the same name belong to the same person.

7TV paints and badges are off by default. Enabling them sends batches of public Kick sender IDs for rendered rows to 7TV. Only IDs are used for these profile queries. Gradient and image paints are supported. Advanced compositing and shadows are not implemented.

Rust fetches allowlisted image URLs on demand. The in-memory cache holds up to 192 images or 2 MiB of encoded data, whichever limit is reached first. Files larger than 1 MiB bypass this cache. Large static RGB and RGBA PNG chat badges are downscaled to fit 64 × 64 pixels before reaching the WebView. It evicts the least recently used images first. The disk cache targets 128 MiB with periodic pruning and a seven-day expiry. This does not include decoded WebView textures. Unsupported images fall back to text. The optional provider_assets integration test relies on current public catalogs and the cosmetics selected by the test account.

## Chat links

Blue web links open in the system browser. Hover over a link or focus it with the keyboard for 400 ms to preview the domain, page title, summary and thumbnail when available. Press Escape or move away to dismiss the card. Some sites block previews or omit metadata.

For YouTube watch, Shorts, live, embed and `youtu.be` links, Chatty requests the title and channel from YouTube oEmbed and a still image from YouTube’s thumbnail host. Only the video ID is used for these requests. Clicking the link preserves the original timestamp and playlist.

Hovering a public X or Twitter post pauses automatic scrolling in that panel while the link is active. Chatty reads the post text through X's oEmbed service. For posts with media, Chatty can send the numeric post ID to FxTwitter and fetch a still image from X's image host. Videos show a cover and duration when available. Click the link to watch in your browser. Disable **X media covers via FxTwitter** in Settings → Links & Media for text-only X previews.

Previews are enabled by default. Turn off **Settings → Links & Media → Link previews on hover** to keep links clickable without requesting previews. Preview requests contact the destination and potentially its redirects and image host, which can see your IP address. Chatty uses a separate client without your Kick login and keeps up to 48 previews per window in memory for reuse within five minutes.

## Sign in and send messages

Anonymous reading remains available. For personal use, register an application in the Kick developer settings with the exact callback URL below.

    http://localhost:47823/auth/callback

Click Sign in, enter your own developer Client ID and Client secret locally, then select Continue with Kick. Never paste a Kick password or tokens into Chatty. Complete consent in the system browser within three minutes and return to the desktop window. The loopback listener binds only to 127.0.0.1. Chatty requests user:read and chat:write. The app secret and refresh token are stored in Windows Credential Manager. The access token stays in memory. Signing out removes local credentials. For remote revocation, remove the application's access in Kick.

Enter sends the current panel's message. Shift+Enter inserts a newline. Only an accepted response clears the composer. Check chat before retrying uncertain deliveries.
## Drafts and message actions

Each tab has its own draft, even when two panels display the same channel. A pencil marks unsent text. Chatty saves drafts as plain text in local WebView storage, separated by account and tab. They stay out of the layout and chat archive. Reopening the app restores drafts for open tabs. Use Ctrl+Shift+T to recover recently closed tabs during the same session. Signing out clears this account's drafts. If storage is unavailable, drafts remain in memory only.

Hover over a message to copy it, mention the sender or open more actions. Right-click a message or focus it and press Shift+F10 to copy the message or username, inspect the sender, or insert a mention or quote. Right-click a link to copy its address. Arrow keys navigate the menu and Escape dismisses it.

Copying uses readable emote names. Hidden and deleted messages have no actions. Mentions and quotes insert editable text into the signed-in panel's draft. They never send automatically or create a threaded Kick reply. Detached windows support copying and inspection only.

Use the reply arrow or right-click **Reply to message** for a native Kick reply. The target stays with the tab's draft until you send or cancel the reply. If the original message is unavailable, cancel the reply to send the text on its own.

Type `@` to suggest recent visible chatters and the broadcaster in the current channel. Use the arrow keys and Enter or Tab, or click a name to insert it. Tab also completes a partial name without an initial @. Escape dismisses suggestions first, then cancels a reply without erasing the text.

Press Tab repeatedly to cycle through matching usernames. Type a partial slash command and press Tab to complete it. Up and Down at the edges of the input recall up to 50 successful sends in the tab's in-memory history. Down returns to the unfinished draft. Recalling text does not send it or restore its old reply target. The composer shows detected link hosts locally and expands for multiple lines.

Signed-in composers check public Kick channel and viewer information roughly once a minute. The mode strip shows follower duration when available, subscriber and emote restrictions, slow mode and known timeout expiry. Slow mode counts down after an accepted message in Chatty. These checks cannot account for sends from other devices. Kick makes the final decision. If delivery is uncertain, check the chat before manually retrying.

## Moderator and broadcaster tools

Select a username to open the user card and search the messages retained in the current channel buffer. Select a particular message to make it the target. Deleted messages stay in memory as flagged rows and appear as placeholders.

To moderate, sign out and sign back in with the optional moderation checkbox selected. This adds the Kick scopes `moderation:ban` and `moderation:chat_message:manage`. The drawer verifies the signed-in account against the channel owner ID or the moderator flag returned by the unofficial Kick channel user endpoint. When the role cannot be verified, actions stay disabled. Kick makes the final authorization decision.

- Timeout accepts 1 to 10,080 minutes. The optional reason is limited to 100 characters.
- Delete message, Timeout and Unban take effect immediately. Unban also removes an active timeout. Permanent bans require confirmation.
- A failed or uncertain request is never automatically retried. Check the channel before trying again.

### Moderation and custom commands

Open Channel tools or enter `/commands` to manage up to 100 local message templates per channel. For example, save `welcome` with `Welcome to {channel}, {args}! — {me}`. Enter `!welcome Alice` or `/welcome Alice` to expand it into an editable draft. Press Enter again to send. Unknown slash commands stay local. Unregistered exclamation commands are ordinary messages for chat bots. Templates are shared by accounts on this device. Incoming chat never triggers commands.

- `/timeout @name 5 spam`, `/ban @name reason`, `/unban @name` and `/delete @name` open a review for the latest visible message from that user. Check the target and message before acting. For an exact message, select Reply and type `/delete`. A named target must match the reply.
- The target must have a visible message in the channel buffer. Permanent bans require a second confirmation. Quick timeout and reason buttons only set form values.
- Channel tools shows your accepted actions in this window, drawn from the last 100 during this session. Signing out clears this history.

### User cards and stream information

**Notes & appearance** stores a per-channel personal note, nickname color and highlight preference in unencrypted WebView storage. These preferences are shared by accounts using this Windows profile. **Archived messages** searches local recordings by channel, username, text and dates. Username matches may include another person if a name changes hands. Top emotes count only visible buffered messages. A moderator's action list covers this session's actions in Chatty.

Click a sender to see their public Kick profile, channel roles, badges and available follow or subscription details. Message counts and timestamps describe visible messages in the current chat buffer only. Local history remains available if Kick cannot return a matching profile.

Click the channel name in the chat header to check the stream title, category, language, viewers, elapsed time, followers and chat restrictions. The panel refreshes every minute while open. A failed refresh retains the last successful snapshot with a warning. The Kick button opens the public channel in your browser.

### Local filtering and OBS

Open Channel tools next to Refresh. Enter one literal phrase per line and apply the filter. Matching ignores case and applies to substrings in the raw message. Filters apply locally and do not modify the channel on Kick.

Click a username and select **Ignore in this channel** to hide their messages. Remove names from the comma-separated list in Channel tools and apply to restore them. Hidden phrases and ignored names persist in the local filters.json file. They also suppress notifications, OBS output, new archive entries and archive search results. Existing archive records are retained.

Channel tools also lets you highlight comma-separated phrases in amber and personal mentions or replies in green. Set your mention name with @ or sign in. Enable live alerts to show the channel and sender in a clickable banner. When Chatty is in the background it also requests Windows taskbar attention, at most once every five seconds. Banners appear in arrival order for six seconds each. Dismiss one to advance. The queue holds 50 alerts including the current banner and discards additional alerts while full. Deleted or filtered messages are skipped. Alerts are off by default. These preferences are saved per channel in WebView storage.

Choose Start overlay and paste the copied URL into an OBS Browser Source on the same computer. The transparent page displays the most recent 25 unfiltered, undeleted messages with emotes. Images are served through the local cache for visible rows only. Missing images fall back to text. The overlay renders emotes independently of desktop appearance settings. No account is required. The HTTP and WebSocket server binds only to 127.0.0.1. Anyone with local access and the URL can read the overlay. Stop overlay to invalidate the URL. Starting it again creates a new URL. Closing the last view stops its overlay.

Moderation tests use mock HTTP responses. The local overlay test uses a real loopback socket. Browser tests simulate desktop IPC and check rendering independently of OBS.

## Archive and message search

Open **Message archive** in the toolbar to record new live messages across open channels. Recording is off by default. Chatty creates an unencrypted SQLite file at `%LOCALAPPDATA%\app.chatty.desktop\archive.db` on first enable. SQLite is bundled with the app. No database server is needed.

- Retention defaults to 30 days and accepts 1–3,650 days. Saving a shorter period permanently removes expired rows. Cleanup also runs at startup and hourly while the app runs.
- Disabling recording keeps existing entries subject to retention. Initial history pages and messages hidden by a filter at arrival are excluded. A deletion observed by the running client removes the matching archived message. Recovered messages are recorded if archiving is active. Deletions missed during disconnects may remain in the archive.
- Writes use a bounded background queue. If the disk fails or the queue fills, some messages may be missing. The archive indicator checks for errors every 30 seconds.

Press **Ctrl+F** or choose **Search messages**. Select open channels or the archive, enter a literal substring, and optionally specify an exact channel, username and inclusive local dates. Clear the prefilled channel to search across channels. Search ignores case and shows 50 results at a time, newest first. Open-channel results are limited to the current in-memory buffers. Search results and user history share the chat emote renderer. Kick markers with or without a name are supported. Third-party codes use currently loaded catalogs, so channel-specific codes may appear as text after closing the channel.

## Desktop content policy

The packaged app restricts scripts to local assets and permits Tauri IPC. Images use local, blob or data URLs. Inline styles remain enabled for dynamic layout and user colors. The separate OBS page uses a hash for its script and serves emotes from its own loopback origin.

## Release notifications

Starting with 0.1.2, Chatty checks the latest stable GitHub release on startup and every six hours. Use **Check for updates** in the main window to check manually. When an update is available, choose **Open GitHub Releases** to view the release in your browser.

Download the Windows x64 installer from [GitHub Releases](https://github.com/codemircan/Chatty/releases/latest), close Chatty and run the installer manually. This also applies to users upgrading from 0.1.0 or 0.1.1. The application never downloads or executes an update package. Windows may display a warning for unsigned executables.

## Development

Install Rust stable MSVC, Visual Studio C++ Build Tools, Windows SDK, WebView2, Node.js and pnpm. Ensure Cargo is on PATH.

- Install dependencies with `pnpm install --frozen-lockfile`.
- Run with `pnpm tauri dev`.
- Check the frontend with `pnpm build`.
- Run offline tests with `cargo test --manifest-path src-tauri/Cargo.toml --lib`.
- Run the optional network test with `cargo test --manifest-path src-tauri/Cargo.toml --lib kick_history -- --ignored`.
- Build with `pnpm tauri build --debug --no-bundle`.

## Optional self-hosted OAuth proxy

The proxy is not deployed by default. Use a trusted operator only. The proxy handles authorization codes, PKCE verifiers, access tokens and refresh tokens. Chat messages go directly to Kick.

1. Register a Kick developer application with the [sign-in callback](#sign-in-and-send-messages). Supply KICK_CLIENT_ID and KICK_CLIENT_SECRET to the server process through a secret manager or environment variables.
2. Use Node.js 22 or newer. Run node proxy/server.mjs. It binds to 127.0.0.1 on PORT (default 47824). For remote use, publish only POST /token behind an HTTPS reverse proxy with rate limits, request size limits and no body logging. Do not expose the development server directly.
3. Start Chatty with CHATTY_CLIENT_ID and CHATTY_PROXY_URL set. Use the proxy base URL without /token. For local testing the base URL is http://127.0.0.1:47824. Never distribute a shared client secret with the desktop app. Sign out before switching configurations.

Tests use synthetic credentials. Run node --test proxy/server.test.mjs and cargo test --manifest-path src-tauri/Cargo.toml --lib. The vault test creates and removes an isolated temporary Windows credential. Playwright simulates account IPC. None of these tests posts a real message.

## Verification

Run `pnpm build` followed by `pnpm exec playwright test` for Edge UI tests with simulated Tauri IPC. For live tests, set `CHATTY_TEST_CHANNEL` to an active channel slug (default blonderabbit) and run `cargo test --manifest-path src-tauri/Cargo.toml --lib -- --include-ignored --skip native_popout`. The live tests require chat activity within 45 seconds.

For the Windows native window test, run `pnpm build` then `node tests/native.mjs`. It starts a temporary Vite preview on port 1420 and verifies that a hidden WebView2 window attaches to a synthetic Rust channel.

## Windows release checks

Use Windows x64 with Microsoft Edge, WebView2, Node.js 24 and pnpm 11. Install the prerequisites above and keep port 1420 free.

1. Run `pnpm install --frozen-lockfile`, `pnpm peers check` and `pnpm audit`.
2. Run `pnpm test` for the production frontend build, proxy tests, offline Rust suite, Edge tests and native WebView2 test. The load test submits 100 batches of 50 messages over five seconds through simulated IPC. It checks virtualization, follow mode, scroll position and appearance preferences. The p95 timing measures synchronous callback time, excluding paint and network latency.
3. Run the live checks in **Verification** separately. These require an active Kick channel.
4. Run `pnpm release:windows` to test, build the Windows installer and generate SHA256SUMS.txt in `src-tauri/target/release/windows-VERSION/`. This requires no signing keys.

Publish the installer, chatty.exe and SHA256SUMS.txt together under a stable vMAJOR.MINOR.PATCH tag. Keep previous releases intact.

## Workspace and notifications

- Press **Ctrl+B** for the sidebar. Type a channel and press Enter to open it. Star up to 64 favorites. Choose **Favorites → Remove** to unstar a channel without closing it or clearing recent history. Enter a group name for the active channel. Recent channels, favorites and groups are local to this computer. The sidebar does not import your Kick following list.
- The sidebar checks channel metadata while open. Enabling favorite live alerts keeps checking favorites in the background. A transition from offline to live triggers an alert. Opening Chatty during an existing broadcast does not.
- Press **Ctrl+I** for the last 200 mentions and highlights. Click a message to jump to its row. The inbox and review queue refer to messages in the live buffer. Closing a channel or removing a message can remove the corresponding entry.
- **Review** flags repeated messages, bursts, multiple links, excessive emotes and uppercase text. Click a flag to inspect the sender. No automatic timeout, deletion or ban is issued.
- Use **Settings → Notifications & Highlights** for quiet hours, muted channels, sounds, Windows notifications and a channel-specific Rust regex. If a saved regex cannot load, the footer identifies the channel. Choose **Retry** or edit the pattern in Settings. Chat stays connected. Enable live alerts in channel tools. Quiet hours use local time and may cross midnight. Quiet mode keeps inbox entries. Desktop alerts omit message text.
- **Settings → General** switches between English and Turkish. Appearance and Chat include dark palettes, custom colors, font, spacing, row separators and timestamp controls.
- **Settings → Windows** offers minimize to tray, always on top, optional startup in the tray and a global **Ctrl+Shift+Space** shortcut to reveal Chatty. Left-click the tray icon to restore the main window. Right-click to exit.

### Search tips

Press **Ctrl+F** and try `channel:levo from:alice has:link after:2026-01-01 before:2026-02-01 hello`. Dates use local midnight and the upper bound is exclusive. Use one content filter per query, either `has:link` or `has:emote`. SQLite builds an FTS5 trigram index on the first archive upgrade. Shorter searches still use substring matching.

Context shows up to 50 messages within 30 seconds on either side. JSON, CSV and TXT export the current page only. Bookmarks save a search for that channel, author and millisecond. They share 20 local slots with saved queries. They do not preserve expired messages. Saved queries can contain private search terms and survive archive deletion. Remove them separately with the × button. Exported files are independent copies.

Open Message archive to inspect database size, exclude a channel from new writes or clear its history. Exclusion preserves existing rows. SQLite can reuse freed space without shrinking the file.
