# Chatty v0.4.0 roadmap

This document preserves the original Windows x64 proposal based on v0.3.0 (09adced). The checkboxes reflect the plan at that time. See the [v0.4.0 release notes](https://github.com/codemircan/Chatty/releases/tag/v0.4.0) for the changes that shipped.

## 0.3.1 — Reliable activity and live status (P0)

- [ ] Derive unread counts from eligible event IDs in [hub.tsx](../src/hub.tsx). The current counter is separate from the filtered rows. Drop deleted, ignored and evicted messages from the count. Opening Inbox acknowledges visible events. A live transition while Inbox is open must leave no phantom badge.
- [ ] Preserve the last successful stream state on transient errors. Display the last check time and a stale indicator. Prevent overlapping requests per channel and back off on repeated failures. Test offline → timeout → live → live for exactly one alert, and unknown → live for none.
- [ ] Surface failed regex restoration in [App.tsx](../src/App.tsx). Keep chat usable and offer a retry. Verify a saved expression after restart and reconnect.
- [ ] Add Windows CI for locked builds, Rust tests, Clippy, proxy tests and Edge UI tests. Run native WebView2 and live network checks separately. Never require a real account for pull requests.

## 0.3.2 — Preferences and language (P1)

- [ ] Extend [appearance exports](../src/appearance.ts) to cover [new style preferences](../src/options.tsx). Import v1 files, validate ranges and colors, preview changes and support undo. Round-trip a custom font, spacing, colors, palette, clock and row styles. Never import account data or silently enable Windows startup.
- [ ] Offer a separate opt-in workspace backup for favorites, groups and layouts. Show a merge preview. Exclude credentials, drafts, notes, message history and OBS access URLs.
- [ ] Move remaining English UI strings and inline translations into shared catalogs. Verify keys, interpolation variables, keyboard focus and Turkish text at 400 × 360 and 150% Windows scaling. Cover user cards, diagnostics, search, review and errors.

## 0.3.3 — Search and bookmarks (P1)

- [ ] Separate [bookmarks and saved searches](../src/searchTools.tsx). Use channel and message ID for new bookmarks, with a timestamp for navigation. Keep old time-based searches intact. Adding 21 bookmarks must not evict a saved search. Show an unavailable state for expired messages without retaining their text.
- [ ] Support bookmarking directly from chat and jumping to the exact result. Test two messages from the same sender in the same millisecond. Center context on the selected ID even when 50 newer messages exist.
- [ ] Keep page export and add cancellable export of all matching results. Stream in batches, preserve filters, protect CSV cells and avoid partial final files. Verify 125 unique matching rows across multiple pages and cancellation.
- [ ] Benchmark [archive queries](../src-tauri/src/archive.rs) on 100,000 and 1 million synthetic rows with active ignore rules and deep pagination. Record the baseline before deciding whether to replace offset paging with a cursor.

## 0.3.4 — Channel and moderation workflows (P1)

- [ ] Add per-channel alert overrides and a single view of muted channels. Show the effective behavior when global quiet hours and channel rules overlap.
- [ ] Make repeat, burst, links, caps and emote thresholds configurable per channel. Explain each flag and allow dismissal. Test false positives during reconnect replay and synchronized emote bursts. No automatic sanctions.
- [ ] Add a combined view for selected channels with a source label on every message. Start read-only. Require an explicit destination before enabling replies. Test identical message IDs across channels and duplicate subscriptions.

## 0.4.0 — Release gate

- [ ] Upgrade an existing 0.3.0 profile and test a clean Windows x64 installation. Verify archive integrity, layouts, preferences and an isolated test account. Test tray restore, a conflicting global shortcut, startup opt-out and monitor removal.
- [ ] Repeat the existing 1,000 messages/s burst test. Run an eight-hour synthetic soak across 12 channels with periodic disconnects and the sidebar open. Record memory, CPU, render latency, reconnects and lost or duplicate IDs. Require no crashes, no unexplained gaps or duplicates and no sustained memory growth after warm-up.
- [ ] Verify all P0 scenarios, document remaining limitations, update screenshots and publish English release notes with SHA-256 checksums after approval.

## Deferred

Investigate Kick following-list import only after confirming a supported permission and endpoint. Until then, use local favorites and workspace import. Defer cloud sync, multi-account sending and automated moderation until account isolation and recovery are designed.
