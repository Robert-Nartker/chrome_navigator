// Buttons whose click can't be taken back. Helpers are refused them (content/guard.ts), and Navi never says one
// worked without looking at the page afterwards (agent.ts).

const FINAL =
  /^(?:send(?: (?:now|message|email|money|reply))?|post|publish|tweet|pay(?: now)?|buy(?: now| it now)?|purchase|place (?:your |my |the )?order|order now|complete (?:order|purchase|payment)|confirm (?:order|purchase|payment|transfer)|submit (?:order|payment)|transfer(?: money| funds)?|delete(?: .*)?|donate(?: now)?)$/i;

export function isFinalAction(label: string): boolean {
  return FINAL.test(
    label
      // "Send ‪(Ctrl-Enter)‬"
      .replace(/[\u200e\u200f\u202a-\u202e]/g, "")
      .replace(/\s*\(.*\)$/, "")
      .trim(),
  );
}
