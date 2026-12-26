import type { Question } from "./sections";

/** Shown on the Contact page, and given to search engines in the same words (contact/layout.tsx). */
export const CONTACT_QUESTIONS: Question[] = [
  {
    q: "How long does it take to set up?",
    a: "Once we approve your registration you can start at once. Most of the time goes into adding your dishes, so it depends on how long your menu is. A guide in the app takes you through it.",
  },
  {
    q: "Do I print the QR codes again when my menu changes?",
    a: "No. The card opens your menu as it is now. Change a price or add a dish, and the same card shows it.",
  },
  {
    q: "Can guests order from their phones?",
    a: "Yes, on the Premium plan. They choose their dishes, send the order, and your staff accept it. On the Basic plan they read the menu and can call a waiter.",
  },
  {
    q: "What if a guest does not know how to scan the card?",
    a: "Most phones read a QR code with the normal camera. The steps are printed on the card, and your staff can still take the order themselves on Premium.",
  },
  {
    q: "Is there a limit on dishes or tables?",
    a: "No. Add as many dishes, tables and QR cards as you need, on either plan.",
  },
];
