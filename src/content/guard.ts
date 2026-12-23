// Helpers work out of the user's sight, on pages that may try to talk them into things. They're told never to
// send, buy or delete; this makes it so, whatever a page has told them.

import { isFinalAction } from "../lib/final-actions";
import { accessibleName } from "./snapshot";

const REFUSED = "Helpers can't do this: leave it ready, and report that it needs the user's OK";

/** Throws if clicking this would do something the user can't take back. */
export function guardClick(el: Element | null) {
  const control = el?.closest("button, a, input, [role=button], [role=menuitem], [role=link]") ?? el;
  if (!control) return;
  const name = accessibleName(control);
  if (isFinalAction(name)) throw new Error(`${REFUSED} (“${name}”).`);
}

/** Throws if Enter here would send a message, or a form with a password or card in it. */
export function guardSubmit(el: Element | null) {
  if (!el) return;
  const box = el as HTMLElement;
  if (box.isContentEditable && !/^(?:combobox|searchbox)$/.test(box.getAttribute("role") ?? "")) throw new Error(`${REFUSED} (Enter may send the message).`);
  const form = el.closest("form");
  if (form?.querySelector("input[type=password], input[autocomplete^=cc-]")) throw new Error(`${REFUSED} (the form asks for a password or a card).`);
}
