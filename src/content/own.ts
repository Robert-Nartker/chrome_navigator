// What Navi draws on a page (the caption, the number tags, the grid) lives in sealed containers. The caption
// shows what the user says and what Navi answers, and the grid holds a picture of the screen: with an open
// container, any page could read them. They're plain <div>s because a page can define a custom element
// ("navi-…") and get into even a sealed one that way.

export type OwnKind = "pill" | "overlay" | "grid";

interface Own {
  host: HTMLElement;
  root: ShadowRoot;
}
/** Shared by every copy of this script in the page's isolated world, which the page itself can't see. */
const own = ((globalThis as { __naviOwn?: Partial<Record<OwnKind, Own>> }).__naviOwn ??= {});

export function ownContainer(kind: OwnKind): Own {
  const host = document.createElement("div");
  const made = { host, root: host.attachShadow({ mode: "closed" }) };
  own[kind] = made;
  return made;
}

/** Whether Navi drew this, not the page. */
export function isOwn(el: Element): boolean {
  return Object.values(own).some((o) => o.host === el);
}
