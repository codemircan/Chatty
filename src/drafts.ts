import { createMutable } from "solid-js/store";
import type { Tab } from "./dock";

const prefix = "chatty.draft.";
const temporary=new URLSearchParams(location.search).has("chat");
type Draft = {
  history: string[];
  reply: string;
  text: string;
  busy: boolean;
  error: string;
  unsaved: boolean;
};
const drafts = new Map<string, Draft>();
function key(user: string, tab: Tab) {
  return prefix + encodeURIComponent(user) + "/" + tab.name + "/" + tab.draftId;
}
export function draftFor(user: string, tab: Tab) {
  const id = key(user, tab);
  let draft = drafts.get(id);
  if (!draft) {
    let text = "",
      reply = "",
      unsaved = false;
    try {
      text = localStorage.getItem(id) ?? "";
      reply = localStorage.getItem(id + "/reply") ?? "";
    } catch {
      unsaved = true;
    }
    draft = createMutable({
      history: [],
      text,
      reply,
      busy: false,
      error: "",
      unsaved,
    });
    drafts.set(id, draft);
  }
  return draft;
}
export function saveDraft(
  user: string,
  tab: Tab,
  draft: Draft,
  text: string,
  reply = draft.reply,
) {
  const id = key(user, tab);
  // A send may finish after logout or after this tab was discarded.
  if (drafts.get(id) !== draft) return;
  draft.text = text;
  draft.reply = reply;
  draft.error = "";
  try {
    if(temporary)return;
    if (text) localStorage.setItem(id, text);
    else localStorage.removeItem(id);
    if (reply) localStorage.setItem(id + "/reply", reply);
    else localStorage.removeItem(id + "/reply");
    draft.unsaved = false;
  } catch {
    draft.unsaved = true;
  }
}

export function pruneDrafts(user: string, tabs: Tab[]) {
  const scope = prefix + encodeURIComponent(user) + "/";
  const keep = new Set(
    tabs.flatMap((tab) => [key(user, tab), key(user, tab) + "/reply"]),
  );
  const orphan = (id: string) => id.startsWith(scope) && !keep.has(id);
  for (const id of drafts.keys()) if (orphan(id)) drafts.delete(id);
  try {
    for (const id of Object.keys(localStorage))
      if (orphan(id)) localStorage.removeItem(id);
  } catch {
    /* Storage may be disabled. In-memory drafts still work. */
  }
}
