import { drawing } from "./activity";
import { localized } from "./options";
import {
  createSignal,
  createMemo,
  createEffect,
  untrack,
  createResource,
  For,
  Show,
  onCleanup,
} from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import i18n from "i18next";
import { imageUrl, type VisualLine } from "./visuals";

const t = (key: string) => String(localized(key));
type Profile = {
  avatar?: string;
  joined?: string;
  following?: string;
  months?: number;
  owner: boolean;
  moderator: boolean;
  staff: boolean;
  badges: string[];
};
type Stream = {
  live: boolean;
  title?: string;
  viewers?: number;
  followers?: number;
  category?: string;
  started?: string;
  language?: string;
  avatar?: string;
  bio?: string;
  verified: boolean;
  slow: boolean;
  interval?: number;
  followersOnly: boolean;
  subscribers: boolean;
  emotes: boolean;
};
function stamp(value?: string) {
  if (!value) return NaN;
  return Date.parse(
    /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d$/.test(value)
      ? value.replace(" ", "T") + "Z"
      : value,
  );
}
function date(value?: string, time = false) {
  const ms = stamp(value);
  if (!Number.isFinite(ms)) return "";
  return new Date(ms).toLocaleString(i18n.language, {
    dateStyle: "medium",
    timeStyle: time ? "short" : undefined,
  });
}
function duration(value: string | undefined, now: number) {
  const mins = Math.floor((now - stamp(value)) / 60000);
  if (!Number.isFinite(mins) || mins < 0) return "";
  return Math.floor(mins / 60) + "h " + (mins % 60) + "m";
}
function Metric(p: { label: string; value?: string | number | null }) {
  return (
    <Show when={p.value != null && p.value !== ""}>
      <div>
        <dt>{t(p.label)}</dt>
        <dd>
          {typeof p.value === "number"
            ? p.value.toLocaleString(i18n.language)
            : p.value}
        </dd>
      </div>
    </Show>
  );
}
function Identity(p: { name: string; avatar?: string; subtitle: string }) {
  const src = imageUrl(() => p.avatar);
  const [failed, fail] = createSignal(false);
  return (
    <div class="person">
      <div class="portrait">
        <Show when={src()} fallback={p.name.slice(0, 1).toUpperCase()}>
          <img src={src()} alt="" />
        </Show>
      </div>
      <div>
        <strong>{p.name}</strong>
        <small>{p.subtitle}</small>
      </div>
      <Show when={/^[a-z0-9_-]+$/i.test(p.name)}>
        <button
          class="toolbutton"
          onClick={() => {
            fail(false);
            void invoke("open_chat_link", {
              url: "https://kick.com/" + p.name.toLowerCase(),
            }).catch(() => fail(true));
          }}
        >
          Kick ↗
        </button>
      </Show>
      <Show when={failed()}>
        <small role="alert">{t("openFailed")}</small>
      </Show>
    </div>
  );
}
export function UserDetails(p: {
  name: string;
  line: VisualLine;
  history: VisualLine[];
}) {
  const { username: user, id } = p.line.sender;
  const [info, { refetch }] = createResource(async () => {
    if (!id) return null;
    return invoke<Profile>("user_info", { name: p.name, user, id }).catch(
      () => null,
    );
  });
  const visible = createMemo(() =>
    p.history.filter((l) => !l.filtered && !l.is_deleted),
  );
  const tags = createMemo(() => {
    const u = info();
    return [
      ...new Set(
        [
          u?.owner && t("broadcaster"),
          u?.moderator && t("moderator"),
          u?.staff && "Kick Staff",
          ...(u?.badges ?? []),
          ...(p.line.sender.identity?.badges_v2 ?? []).map((b) => b.name),
        ].filter(Boolean),
      ),
    ];
  });
  return (
    <div class="details">
      <Identity
        name={user}
        avatar={info()?.avatar}
        subtitle={id ? "ID " + id : "#" + p.name}
      />
      <div class="chips">
        <For each={tags()}>{(tag) => <span>{tag}</span>}</For>
      </div>
      <dl>
        <Metric label="joinedKick" value={date(info()?.joined)} />
        <Metric label="followingSince" value={date(info()?.following)} />
        <Metric label="subMonths" value={info()?.months || undefined} />
        <Metric label="visibleCount" value={visible().length} />
        <Metric
          label="firstSeenHere"
          value={date(visible()[visible().length - 1]?.created_at, true)}
        />
        <Metric
          label="lastSeenHere"
          value={date(visible()[0]?.created_at, true)}
        />
      </dl>
      <Show when={info.loading}>{t("loadingDetails")}</Show>
      <Show when={!info.loading && !info()}>
        <small>{t("profileMissing")}</small>{" "}
        <Show when={id}>
          <button onClick={() => void refetch()}>{t("retryDetails")}</button>
        </Show>
      </Show>
    </div>
  );
}
export function StreamDetails(p: {
  name: string;
  onLive?: (live: boolean) => void;
}) {
  const [now, tick] = createSignal(Date.now()),
    [data, set] = createSignal<Stream>(),
    [busy, load] = createSignal(false),
    [failed, fail] = createSignal(false),
    [updated, mark] = createSignal("");
  let closed = false;
  async function refresh() {
    if (busy()) return;
    load(true);
    try {
      const v = await invoke<Stream>("stream_info", { name: p.name });
      if (closed) return;
      set(v);
      p.onLive?.(v.live);
      tick(Date.now());
      mark(new Date().toLocaleTimeString(i18n.language));
      fail(false);
    } catch {
      fail(true);
    } finally {
      load(false);
    }
  }
  createEffect(() => {
    if (!drawing()) return;
    tick(Date.now());
    void untrack(refresh);
    const timer = setInterval(() => void refresh(), 60000);
    const clock = setInterval(() => tick(Date.now()), 10000);
    onCleanup(() => {
      clearInterval(timer);
      clearInterval(clock);
    });
  });
  onCleanup(() => {
    closed = true;
  });
  return (
    <>
      <Show when={data()}>
        {(v) => (
          <div class="details">
            <Identity
              name={p.name}
              avatar={v().avatar}
              subtitle={v().verified ? t("verifiedChannel") : t("kickChannel")}
            />
            <div class="chips">
              <span classList={{ onAir: v().live }}>
                {t(v().live ? "onAir" : "offAir")}
              </span>
              <Show when={v().live && v().category}>
                <span>{v().category}</span>
              </Show>
              <Show when={v().live && v().language}>
                <span>{v().language?.toUpperCase()}</span>
              </Show>
            </div>
            <Show when={v().live}>
              <h3>{v().title}</h3>
            </Show>
            <dl>
              <Show when={v().live}>
                <Metric label="streamViewers" value={v().viewers} />
                <Metric
                  label="streamDuration"
                  value={duration(v().started, now())}
                />
                <Metric label="streamStart" value={date(v().started, true)} />
              </Show>
              <Metric label="streamFollowers" value={v().followers} />
            </dl>
            <p>{v().bio}</p>
            <div class="chips">
              <Show when={v().slow}>
                <span>
                  {t("slowChat")} {v().interval ? v().interval + "s" : ""}
                </span>
              </Show>
              <For each={["followersOnly", "subscribers", "emotes"] as const}>
                {(key) => (
                  <Show when={v()[key]}>
                    <span>{t("mode_" + key)}</span>
                  </Show>
                )}
              </For>
            </div>
            <small>
              {t("updatedAt")} {updated()}
            </small>
          </div>
        )}
      </Show>
      <Show when={failed()}>
        <p role="alert">{t("streamMissing")}</p>
      </Show>
      <button
        class="toolbutton"
        disabled={busy()}
        onClick={() => void refresh()}
      >
        {t(busy() ? "loadingDetails" : "refreshStream")}
      </button>
    </>
  );
}
