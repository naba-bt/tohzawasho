// Where a restaurant has no ordering from phones, a guest still builds "Your picks" to show the waiter. The words
// must never read like an order: the guest is told twice that ordering is not available here.
import { describe, expect, it } from "vitest";
import { NO_ORDERING_NOTICE, listTitle } from "@/components/customer-menu/OrderBar";

describe("the list's name", () => {
  it("is Your picks where ordering from phones is off, and an order where it is on", () => {
    expect(listTitle(false)).toBe("Your picks");
    expect(listTitle(true)).toBe("Your order");
    expect(listTitle(true, true)).toBe("Our order");
  });
});

describe("the notice where ordering is off", () => {
  it("says at the top of the menu that ordering is not available, and what to do instead", () => {
    expect(NO_ORDERING_NOTICE.title).toMatch(/isn't available/);
    expect(NO_ORDERING_NOTICE.body).toMatch(/Your picks/);
    expect(NO_ORDERING_NOTICE.body).toMatch(/tell your waiter/);
  });

  it("says under the list that it is not an order and to show it to the waiter", () => {
    expect(NO_ORDERING_NOTICE.list).toMatch(/not an order/i);
    expect(NO_ORDERING_NOTICE.list).toMatch(/show this list to your waiter/i);
  });

  it("never offers to send anything", () => {
    const all = Object.values(NO_ORDERING_NOTICE).join(" ");
    expect(all).not.toMatch(/send|submit|place your order/i);
  });
});
