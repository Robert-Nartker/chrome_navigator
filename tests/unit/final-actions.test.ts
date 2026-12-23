import { describe, expect, it } from "vitest";
import { isFinalAction, needsSeeing } from "../../src/lib/final-actions";

describe("actions that can't be taken back", () => {
  it("knows them by their button's name, and leaves ordinary buttons alone", () => {
    for (const name of ["Send", "Send ‪(Ctrl-Enter)‬", "Pay $20.00", "Buy now", "Place your order", "Delete forever", "Confirm booking", "Submit application", "Post"]) expect(isFinalAction(name), name).toBe(true);
    // A helper may open a reply, a checkout page or a post to read; Navi still looks before saying it worked.
    for (const name of ["Reply", "Checkout", "Save", "Post comment"]) expect(needsSeeing(name), name).toBe(true);
    for (const name of ["Reply", "Checkout", "Posts", "Sender details", "Payments", "Search"]) expect(isFinalAction(name), name).toBe(false);
    for (const name of ["Search", "Next", "Subscribe", "Add to cart", "Sarah Chen"]) expect(needsSeeing(name), name).toBe(false);
  });
});
