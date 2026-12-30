<p align="center">
  <img src="public/chatty.svg" width="88" height="88" alt="Chatty logo">
</p>

<h1 align="center">Chatty</h1>

<p align="center">
  A Windows desktop client for reading, replying to, and moderating Kick chats.
</p>

<p align="center">
  <a href="https://github.com/codemircan/Chatty/releases/latest"><img alt="Latest GitHub release" src="https://img.shields.io/github/v/release/codemircan/Chatty?style=flat&amp;color=36c982&amp;label=release"></a>
  <img alt="Windows x64" src="https://img.shields.io/badge/Windows-x64-2878D0">
  <img alt="Tauri 2" src="https://img.shields.io/badge/Tauri-2-24C8DB?logo=tauri">
  <img alt="Rust" src="https://img.shields.io/badge/Rust-2B2D31?logo=rust">
  <img alt="SolidJS" src="https://img.shields.io/badge/SolidJS-385F89?logo=solid">
  <a href="LICENSE"><img alt="GNU AGPL v3" src="https://img.shields.io/badge/license-AGPL--3.0-36c982"></a>
</p>

<p align="center">
  <a href="https://github.com/codemircan/Chatty/releases/latest"><strong>Download for Windows</strong></a> ·
  <a href="docs/guide.md">User guide</a> ·
  <a href="#build-from-source">Build from source</a> ·
  <a href="https://github.com/codemircan/Chatty/issues">Report an issue</a>
</p>

![Two Kick channels side by side in Chatty, each with a highlighted mention and its own message composer](docs/images/workspace.png)

## Get started

1. Download the **x64 setup executable** from the [latest release](https://github.com/codemircan/Chatty/releases/latest). Close Chatty before upgrading. Windows may show a warning because the binaries are unsigned.
2. Open Chatty, enter a Kick channel name or URL, and press **Enter**. You can read public chat without an account.
3. Press **Ctrl+T** to open another channel. Drag its tab to the edge of the chat to see both conversations side by side.

To send messages, [connect your Kick developer application](docs/guide.md#sign-in-and-send-messages). Moderation permissions are optional. Chatty checks GitHub for updates and leaves installation to you.

## Working with chat

| Task | How to do it |
| --- | --- |
| Follow several channels | Arrange up to 32 channels in 12 panels. Save a layout or move a chat to another monitor. |
| Read a pinned message | Click the pin header above chat to collapse or expand the message, including in a detached window. |
| Check a connection | Click the signal bars beside the channel name to see server activity, reconnects and possible gaps in chat history. |
| Reply without losing your place | Right-click a message to reply, quote, or copy it. Type `@` to complete a username. Each tab keeps its own draft. |
| Choose an emote | Open the [emote picker](docs/guide.md#choosing-emotes), type a colon to complete a code or right-click a favorite. |
| Catch important messages | Highlight phrases and mentions, enable taskbar alerts, or ignore a user in one channel. |
| Organize channels | Open **Ctrl+B** to group channels, star favorites and filter live streams. |
| Review activity | Use **Ctrl+I** for mentions and highlights. The Review tab flags potential spam for manual inspection. |
| Look up a conversation | Press **Ctrl+F** to search by text, sender, channel, or date. Enable the local SQLite archive to search beyond the live buffer. |
| Moderate a channel | Review a message in the user card, apply a timeout preset, or use [moderation commands](docs/guide.md#moderation-and-custom-commands). |
| Show chat on stream | Start an [OBS overlay](docs/guide.md#local-filtering-and-obs) from **Channel tools** and paste its local URL into a Browser Source. |

### Inside a channel

| User card | Stream information |
| :--- | :--- |
| [![User card with badges, account dates and searchable message history](docs/images/user-card.png)](docs/images/user-card.png) | [![Stream panel with title, category, viewer count, uptime and slow mode](docs/images/stream.png)](docs/images/stream.png) |
| Click a username to see badges, follow dates, and recent messages. | Click the channel name to check the broadcast and chat restrictions. |

*Screenshots show the Chatty interface with sample accounts and conversations.*

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+K` | Find a tab |
| `Ctrl+T` / `Ctrl+W` / `Ctrl+Shift+T` | Open, close, or reopen a tab |
| `Ctrl+Backslash` / `Ctrl+Shift+Backslash` | Split right or below |
| `Ctrl+F` | Search messages |
| `Enter` / `Shift+Enter` | Send a message or insert a line break |

## Privacy and storage

After a connection interruption, Chatty checks recent history for missed messages. **Settings → Diagnostics → Show connections** shows recovery status and possible gaps.

Open **Settings** with **Ctrl + ,** to choose English or Turkish, adjust colors and typography, set quiet hours or configure Windows integration. See [workspace shortcuts and search](docs/guide.md#workspace-and-notifications). [Settings guide](docs/guide.md#settings)

The [message archive](docs/guide.md#archive-and-message-search) is off by default. If enabled, it stores messages in an unencrypted local database. Drafts, personal notes, favorites and custom commands are also stored locally. Hover previews can contact external sites. You can disable them under **Settings → Links & Media**.

Chatty is an independent project. Some features use unofficial Kick endpoints and may stop working if those endpoints change.

## Build from source

On Windows x64, install Rust stable with the MSVC toolchain, Visual Studio C++ Build Tools, the Windows SDK, WebView2, Node.js 24, and pnpm 11.

```powershell
git clone https://github.com/codemircan/Chatty.git
cd Chatty
pnpm install --frozen-lockfile
pnpm tauri dev
```

Run `pnpm test` for the frontend build, proxy tests, Rust tests, Edge UI tests, and native WebView2 check. Run `pnpm release:windows` to test and package the app. See the [Windows release checklist](docs/guide.md#windows-release-checks) for prerequisites and live checks.

### Windows CI

[Windows CI](.github/workflows/windows.yml) runs on pushes to `main`, pull requests and manual dispatch. It checks Rust formatting and Clippy, builds the frontend, and runs proxy, Rust, Edge and WebView2 tests. The workflow uses read-only repository permissions and requires no Kick account or release credentials. Live service checks stay separate.

## License

[GNU Affero General Public License v3.0](LICENSE)
