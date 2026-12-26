// lib/plans/company.ts
// Who sends the subscription invoices and where restaurants pay: printed on every invoice (docs/plans/subscription-plans.md, 7.2).
// What is still null is left out of the invoice, and the platform's Billing page says that it is missing.

export interface BankAccount {
  bank: string;
  accountName: string;
  accountNumber: string;
}

export const COMPANY = {
  name: "Toh Zawa Sho",
  address: "Innovate Bhutan, Nazhoen Pelri\nYDF Complex, Thimphu" as string | null,
  /** Taxpayer number. */
  tpn: null as string | null,
  /** Who signs the invoice, for example "Name, Managing Director". */
  signatory: null as string | null,
  bankAccounts: [] as readonly BankAccount[],
};

/** What is still to be filled in above, in words. */
export function missingCompanyDetails(company: typeof COMPANY = COMPANY): string[] {
  return [
    company.address === null && "address",
    company.tpn === null && "TPN",
    company.bankAccounts.length === 0 && "bank account",
    company.signatory === null && "who signs",
  ].filter((detail): detail is string => detail !== false);
}
