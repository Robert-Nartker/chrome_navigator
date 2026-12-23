// Buttons whose click can't be taken back. Helpers are refused them (content/guard.ts), and Navi never says one
// worked without looking at the page afterwards (agent.ts).

/** Names that end something: "Send", "Pay $20.00", "Place your order", "Delete forever". */
const FINAL =
  /^(?:send|publish|tweet|pay|buy|purchase|donate|transfer|delete|place (?:your |my |the )?order|order now|book now|complete (?:order|purchase|payment|booking)|confirm (?:order|purchase|payment|transfer|booking|reservation)|submit (?:order|payment|application))\b|^post(?: (?:now|comment|reply|review|tweet))?$/i;
/** Also worth a look before saying they worked, though they often only open something ("Reply", "Checkout"). */
const WORTH_A_LOOK = /^(?:reply|post|comment|submit|confirm|check ?out|book|order|reserve|sign up|register|apply|save|unsubscribe|remove)\b/i;

const clean = (label: string) =>
  label
    // "Send ‪(Ctrl-Enter)‬"
    .replace(/[\u200e\u200f\u202a-\u202e]/g, "")
    .replace(/\s*\(.*\)$/, "")
    .trim();

/** A click the user can't take back. */
export const isFinalAction = (label: string) => FINAL.test(clean(label));

/** A click whose result has to be seen before saying it worked. */
export const needsSeeing = (label: string) => FINAL.test(clean(label)) || WORTH_A_LOOK.test(clean(label));
