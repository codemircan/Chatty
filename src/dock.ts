export type Tab = {
  draftId: string;
  name: string;
  label: string;
  pinned: boolean;
};
export type Group = {
  mentionsOnly?: boolean;
  id: string;
  tabs: Tab[];
  active: string;
};
export type Tree =
  string | { axis: "x" | "y"; ratio: number; a: Tree; b: Tree };
export type Layout = {
  version: 1;
  groups: Group[];
  tree: Tree;
  focus: string;
  mention: string;
};
export const group = (tabs: Tab[] = []): Group => ({
  id: crypto.randomUUID(),
  tabs,
  active: tabs[0]?.name ?? "",
});
export function initial(): Layout {
  const g = group();
  return { version: 1, groups: [g], tree: g.id, focus: g.id, mention: "" };
}
export function restore(raw: string): Layout {
  const d: Layout = JSON.parse(raw);
  const check = (v: boolean) => {
    if (!v) throw Error("layoutError");
  };
  check(
    d.version === 1 &&
      d.groups.length > 0 &&
      d.groups.length <= 12 &&
      typeof d.mention === "string",
  );
  const ids = new Set(d.groups.map((g) => g.id));
  check(ids.size === d.groups.length && ids.has(d.focus));
  function visit(n: Tree) {
    if (typeof n === "string") {
      check(ids.delete(n));
      return;
    }
    check(
      ["x", "y"].includes(n.axis) &&
        typeof n.ratio === "number" &&
        n.ratio >= 0.15 &&
        n.ratio <= 0.85,
    );
    visit(n.a);
    visit(n.b);
  }
  visit(d.tree);
  check(!ids.size);
  const draftIds = new Set<string>();
  for (const g of d.groups) {
    check(
      Array.isArray(g.tabs) &&
        g.tabs.length <= 32 &&
        new Set(g.tabs.map((t) => t.name)).size === g.tabs.length,
    );
    for (const t of g.tabs) {
      check(
        typeof t.name === "string" &&
          /^[a-z0-9_-]{1,64}$/.test(t.name) &&
          typeof t.label === "string" &&
          typeof t.pinned === "boolean",
      );
      if (
        typeof t.draftId !== "string" ||
        !/^[a-f0-9-]{36}$/.test(t.draftId) ||
        draftIds.has(t.draftId)
      )
        t.draftId = crypto.randomUUID();
      draftIds.add(t.draftId);
    }
    check(
      !g.active ? g.active === "" : g.tabs.some((t) => t.name === g.active),
    );
  }
  return d;
}
export function replace(n: Tree, id: string, next: Tree): Tree {
  if (typeof n === "string") return n === id ? next : n;
  return { ...n, a: replace(n.a, id, next), b: replace(n.b, id, next) };
}
export function prune(n: Tree, id: string): Tree {
  if (typeof n === "string") return n;
  if (n.a === id) return n.b;
  if (n.b === id) return n.a;
  return { ...n, a: prune(n.a, id), b: prune(n.b, id) };
}
export function geometry(root: Tree) {
  const boxes = new Map<string, string>();
  const bars: {
    node: Exclude<Tree, string>;
    css: string;
    start: number;
    size: number;
  }[] = [];
  function layout(n: Tree, x: number, y: number, w: number, h: number) {
    const css =
      "left:" + x + "%;top:" + y + "%;width:" + w + "%;height:" + h + "%;";
    if (typeof n === "string") {
      boxes.set(n, css);
      return;
    }
    const horizontal = n.axis === "x",
      a = w * n.ratio,
      b = h * n.ratio;
    bars.push({
      node: n,
      start: horizontal ? x : y,
      size: horizontal ? w : h,
      css:
        css +
        (horizontal
          ? "left:" + (x + a) + "%;width:6px;transform:translateX(-50%)"
          : "top:" + (y + b) + "%;height:6px;transform:translateY(-50%)"),
    });
    if (horizontal) {
      layout(n.a, x, y, a, h);
      layout(n.b, x + a, y, w - a, h);
    } else {
      layout(n.a, x, y, w, b);
      layout(n.b, x, y + b, w, h - b);
    }
  }
  layout(root, 0, 0, 100, 100);
  return { boxes, bars };
}

export function preset(d: Layout, mode: string): Layout {
  const tabs = [
    ...new Map(
      d.groups.flatMap((g) => g.tabs).map((t) => [t.name, { ...t }]),
    ).values(),
  ];
  tabs.sort((a, b) => Number(b.pinned) - Number(a.pinned));
  const main = group(tabs);
  main.active = d.groups.find((g) => g.id === d.focus)?.active || main.active;
  const result: Layout = {
    version: 1,
    mention: d.mention,
    focus: main.id,
    tree: main.id,
    groups: [main],
  };
  if (mode === "readerLayout") return result;
  const selected = tabs.find((t) => t.name === main.active);
  const mentions = group(
    selected ? [{ ...selected, draftId: crypto.randomUUID() }] : [],
  );
  mentions.mentionsOnly = true;
  result.groups.push(mentions);
  let side: Tree = mentions.id;
  if (mode === "hostLayout") {
    const other = tabs.find((t) => t !== selected);
    const guest = group(
      other ? [{ ...other, draftId: crypto.randomUUID() }] : [],
    );
    result.groups.push(guest);
    side = { axis: "y", ratio: 0.5, a: mentions.id, b: guest.id };
  }
  result.tree = { axis: "x", ratio: 0.61, a: main.id, b: side };
  return result;
}
