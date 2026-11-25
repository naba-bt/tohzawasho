import { describe, expect, it } from "vitest";
import { payerProblem, splitProblem, type BillableLine } from "@/lib/orders/split-validation";
import { amountsFromPercentages, distributeByItem, distributeEqual, toSelectedItems } from "@/lib/utils/split-bill";
import type { PaymentParticipant } from "@/lib/types/order";

// The payers of a payment (audit F08, issue #118): what is checked from the request alone, and what is checked
// against the bill. Amounts below are worked out with the same helpers the owner's dialog uses, so a payload the
// dialog really sends must pass, and the payloads it never sends must not.

const MOMO = "44444444-1111-0000-0000-000000000001";
const MOMO_R = "55555555-1111-0000-0000-000000000001";
const SUJA = "44444444-1111-0000-0000-000000000002";
const SUJA_R = "55555555-1111-0000-0000-000000000002";
const KEY_MOMO = `${MOMO}::${MOMO_R}`;
const KEY_SUJA = `${SUJA}::${SUJA_R}`;

// A bill of 2 momo and 1 suja at 100 each: subtotal 300, total 346.5 after GST 5% and service charge 10%.
const lines: BillableLine[] = [
  { menu_item_id: MOMO, size_id: MOMO_R, unit_price: 100, quantity: 2 },
  { menu_item_id: SUJA, size_id: SUJA_R, unit_price: 100, quantity: 1 },
];
const SUBTOTAL = 300;
const TOTAL = 346.5;

const unique = [
  { item_key: KEY_MOMO, menu_item_id: MOMO, size_id: MOMO_R, item_name: "Pork Momo", size_name: "Regular", unit_price: 100, quantity: 2, subtotal: 200 },
  { item_key: KEY_SUJA, menu_item_id: SUJA, size_id: SUJA_R, item_name: "Suja", size_name: "Regular", unit_price: 100, quantity: 1, subtotal: 100 },
];

let n = 0;
const payer = (over: Partial<PaymentParticipant> = {}): PaymentParticipant => {
  n += 1;
  return { participant_id: `p${n}`, person_index: n, phone_number: "17123456", bank_name: "Cash", journal_number: null, amount: 100, percentage: null, selected_items: [], ...over };
};
const reset = () => { n = 0; };

describe("payerProblem: from the request alone", () => {
  it("accepts a single payer, and splits the dialog really sends", () => {
    reset();
    expect(payerProblem("pay_all", "none", [payer()])).toBeNull();
    expect(payerProblem("split_bill", "equal", [payer(), payer()])).toBeNull();
    expect(payerProblem("split_bill", "percentage", [payer({ percentage: 40 }), payer({ percentage: 60 })])).toBeNull();
  });

  it("does not ask a cash payer for a phone number, but does ask anyone paying another way", () => {
    reset();
    expect(payerProblem("pay_all", "none", [payer({ phone_number: "" })])).toBeNull();
    reset();
    expect(payerProblem("pay_all", "none", [payer({ phone_number: "  ", bank_name: "mBOB", journal_number: "TXN1" })])).toMatch(/phone number is required/i);
    reset();
    expect(payerProblem("pay_all", "none", [payer({ bank_name: "mBOB", journal_number: " " })])).toMatch(/journal number is required/i);
  });

  it("refuses a mode and strategy that do not belong together", () => {
    reset();
    expect(payerProblem("pay_all", "equal", [payer()])).toMatch(/cannot be split/);
    reset();
    expect(payerProblem("split_bill", "none", [payer(), payer()])).toMatch(/Choose how the bill is split/);
    reset();
    expect(payerProblem("pay_all", "none", [payer(), payer()])).toMatch(/exactly one payer/);
    reset();
    expect(payerProblem("split_bill", "equal", [payer()])).toMatch(/at least two payers/);
  });

  it("refuses an unknown payment method, a missing or negative amount, and a payer listed twice", () => {
    reset();
    expect(payerProblem("pay_all", "none", [payer({ bank_name: "Bitcoin" as never })])).toMatch(/not recognised/);
    reset();
    expect(payerProblem("pay_all", "none", [payer({ amount: 0 })])).toMatch(/greater than zero/);
    reset();
    expect(payerProblem("pay_all", "none", [payer({ amount: Number.NaN })])).toMatch(/greater than zero/);
    reset();
    expect(payerProblem("split_bill", "equal", [payer({ participant_id: "same" }), payer({ participant_id: "same" })])).toMatch(/listed once/);
    reset();
    expect(payerProblem("split_bill", "equal", [payer({ person_index: 1 }), payer({ person_index: 1 })])).toMatch(/own position/);
  });

  it("holds percentages to 0 to 100, to one each, and to a total of 100", () => {
    reset();
    expect(payerProblem("split_bill", "percentage", [payer({ percentage: 50 }), payer({ percentage: 40 })])).toMatch(/total 100/);
    reset();
    expect(payerProblem("split_bill", "percentage", [payer({ percentage: 150 }), payer({ percentage: -50 })])).toMatch(/above 0 and up to 100/);
    reset();
    expect(payerProblem("split_bill", "percentage", [payer({ percentage: 100 }), payer({ percentage: null })])).toMatch(/above 0 and up to 100/);
    reset();
    expect(payerProblem("split_bill", "equal", [payer({ percentage: 50 }), payer({ percentage: 50 })])).toMatch(/only used when splitting by percentage/);
  });

  it("refuses items sent with a strategy that does not use them", () => {
    reset();
    const items = toSelectedItems(unique, { [KEY_MOMO]: 1 });
    expect(payerProblem("split_bill", "equal", [payer({ selected_items: items }), payer()])).toMatch(/only used when splitting by item/);
  });
});

describe("splitProblem: against the bill", () => {
  const run = (strategy: "equal" | "by_item" | "percentage", participants: PaymentParticipant[]) =>
    splitProblem({ paymentMode: "split_bill", splitStrategy: strategy, participants, orderTotal: TOTAL, lines });

  it("does not look at a single payment", () => {
    reset();
    expect(splitProblem({ paymentMode: "pay_all", splitStrategy: "none", participants: [payer({ amount: 1 })], orderTotal: TOTAL, lines })).toBeNull();
  });

  describe("equally", () => {
    it("accepts the amounts the dialog works out, for two, three and seven payers", () => {
      for (const count of [2, 3, 7]) {
        reset();
        const amounts = distributeEqual(TOTAL, count);
        expect(run("equal", amounts.map((amount) => payer({ amount })))).toBeNull();
      }
    });
    it("refuses amounts that add up to the bill but are not an equal split", () => {
      reset();
      expect(run("equal", [payer({ amount: 300 }), payer({ amount: 46.5 })])).toMatch(/do not match how the bill was split/);
    });
  });

  describe("by percentage", () => {
    it("accepts the amounts the dialog works out", () => {
      reset();
      const percentages = [33.33, 33.33, 33.34];
      const amounts = amountsFromPercentages(TOTAL, percentages);
      expect(run("percentage", amounts.map((amount, i) => payer({ amount, percentage: percentages[i] })))).toBeNull();
    });
    it("refuses amounts that do not follow the percentages, even when they add up to the bill", () => {
      reset();
      expect(run("percentage", [payer({ amount: 300, percentage: 50 }), payer({ amount: 46.5, percentage: 50 })])).toMatch(/do not match/);
    });
  });

  describe("by item", () => {
    // Person 1 has both momo and the suja, person 2 has the other momo.
    const split = (alloc: Array<Record<string, number>>) => {
      reset();
      const base = alloc.map((a) => Object.entries(a).reduce((sum, [, q]) => sum + q * 100, 0));
      const amounts = distributeByItem(base, SUBTOTAL, TOTAL);
      return alloc.map((a, i) => payer({ amount: amounts[i], selected_items: toSelectedItems(unique, a) }));
    };

    it("accepts what the dialog sends when every item is given out", () => {
      expect(run("by_item", split([{ [KEY_MOMO]: 1, [KEY_SUJA]: 1 }, { [KEY_MOMO]: 1 }]))).toBeNull();
      expect(run("by_item", split([{ [KEY_MOMO]: 2 }, { [KEY_SUJA]: 1 }]))).toBeNull();
    });

    it("refuses a line that is not on the bill", () => {
      const people = split([{ [KEY_MOMO]: 2 }, { [KEY_SUJA]: 1 }]);
      people[1].selected_items = [{ ...people[1].selected_items![0], menu_item_id: "99999999-0000-0000-0000-000000000009", selection_id: `99999999-0000-0000-0000-000000000009::${SUJA_R}` }];
      expect(run("by_item", people)).toMatch(/not all on this bill/);
    });

    it("refuses more portions than were ordered", () => {
      const people = split([{ [KEY_MOMO]: 2 }, { [KEY_SUJA]: 1, [KEY_MOMO]: 1 }]);
      expect(run("by_item", people)).toMatch(/exactly one payer/);
    });

    it("refuses items that were left with nobody", () => {
      const people = split([{ [KEY_MOMO]: 1 }, { [KEY_SUJA]: 1 }]);
      expect(run("by_item", people)).toMatch(/exactly one payer/);
    });

    it("refuses a selection id that is not its dish, a price that is not the bill's and a fractional quantity", () => {
      let people = split([{ [KEY_MOMO]: 2 }, { [KEY_SUJA]: 1 }]);
      people[0].selected_items![0].selection_id = "anything";
      expect(run("by_item", people)).toMatch(/not all on this bill/);

      people = split([{ [KEY_MOMO]: 2 }, { [KEY_SUJA]: 1 }]);
      people[0].selected_items![0].unit_price = 1;
      people[0].selected_items![0].subtotal = 2;
      expect(run("by_item", people)).toMatch(/not all on this bill/);

      people = split([{ [KEY_MOMO]: 2 }, { [KEY_SUJA]: 1 }]);
      people[0].selected_items![0].quantity = 1.5;
      expect(run("by_item", people)).toMatch(/not all on this bill/);
    });

    it("refuses amounts that do not follow from the items, even when they add up to the bill", () => {
      const people = split([{ [KEY_MOMO]: 2 }, { [KEY_SUJA]: 1 }]);
      const total = people[0].amount + people[1].amount;
      people[0].amount = 1;
      people[1].amount = Math.round((total - 1) * 100) / 100;
      expect(run("by_item", people)).toMatch(/do not match/);
    });

    it("refuses a payer with no items", () => {
      reset();
      const people = [
        payer({ amount: TOTAL - 50, selected_items: toSelectedItems(unique, { [KEY_MOMO]: 2, [KEY_SUJA]: 1 }) }),
        payer({ amount: 50, selected_items: [] }),
      ];
      expect(run("by_item", people)).toMatch(/at least one item/);
    });

    it("refuses a by-item split of a bill where one dish has two prices, whatever the amounts", () => {
      reset();
      // one momo at 100, another at 200, one tea at 100: total 400, no charges
      const TEA = "44444444-1111-0000-0000-000000000003";
      const TEA_R = "55555555-1111-0000-0000-000000000003";
      const KEY_TEA = `${TEA}::${TEA_R}`;
      const mixed: BillableLine[] = [
        { menu_item_id: MOMO, size_id: MOMO_R, unit_price: 100, quantity: 1 },
        { menu_item_id: MOMO, size_id: MOMO_R, unit_price: 200, quantity: 1 },
        { menu_item_id: TEA, size_id: TEA_R, unit_price: 100, quantity: 1 },
      ];
      const momoItem = { selection_id: KEY_MOMO, menu_item_id: MOMO, size_id: MOMO_R, item_name: "Pork Momo", size_name: "Regular", unit_price: 100, quantity: 2, subtotal: 200 };
      const teaItem = { selection_id: KEY_TEA, menu_item_id: TEA, size_id: TEA_R, item_name: "Tea", size_name: "Regular", unit_price: 100, quantity: 1, subtotal: 100 };
      // the reviewer's case: a payer with only the tea is asked for 399 while the total still balances
      const wrong = [payer({ amount: 1, selected_items: [momoItem] }), payer({ amount: 399, selected_items: [teaItem] })];
      const right = [payer({ amount: 300, selected_items: [momoItem] }), payer({ amount: 100, selected_items: [teaItem] })];
      for (const people of [wrong, right]) {
        expect(splitProblem({ paymentMode: "split_bill", splitStrategy: "by_item", participants: people, orderTotal: 400, lines: mixed })).toMatch(/two different prices, so it cannot be split by item/);
      }
      // equal and percentage splits still work on the same bill
      expect(splitProblem({ paymentMode: "split_bill", splitStrategy: "equal", participants: [payer({ amount: 200 }), payer({ amount: 200 })], orderTotal: 400, lines: mixed })).toBeNull();
    });
  });
});
