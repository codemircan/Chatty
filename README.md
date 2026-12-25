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

Enter a Kick channel name or URL. Chatty loads recent history and starts a read-only Centrifugo subscription. Each distinct channel uses one socket and a 1,000-message memory buffer. Closing the tab cancels the stream. Chat history stays in memory.

Live chat indicates subscription acknowledgement, not broadcaster status. Connections retry after disconnects. Messages during outages can be missed. Refresh retrieves recent history. Kick's unofficial endpoints may change.

## Verification

Run pnpm build followed by pnpm exec playwright test for Edge UI tests with simulated Tauri IPC. For live tests, set CHATTY_TEST_CHANNEL to an active channel slug (default blonderabbit) and run cargo test --manifest-path src-tauri/Cargo.toml --lib -- --include-ignored. The live tests require chat activity within 45 seconds.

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
