// components/landing/screens.ts
// The real screens on the public site: taken from the app running with demo data (a made-up restaurant, "Red Rice House").
// Nothing here is a drawing, except the phone's and the tablet's own bars at the top. When a screen in the app changes, take the picture again rather than editing it.

export interface Screen {
  src: string;
  width: number;
  height: number;
  alt: string;
}

const phone = (name: string, alt: string): Screen => ({ src: `/landing/${name}.webp`, width: 780, height: 1688, alt });
const tablet = (name: string, alt: string): Screen => ({ src: `/landing/${name}.webp`, width: 1770, height: 1230, alt });
const laptop = (name: string, alt: string, height = 1200): Screen => ({ src: `/landing/${name}.webp`, width: 1920, height, alt });
/** The page alone, without the browser's bars: the first picture of a recording. */
const phonePage = (name: string, alt: string): Screen => ({ src: `/landing/${name}.webp`, width: 600, height: 1117, alt });
const tabletPage = (name: string, alt: string): Screen => ({ src: `/landing/${name}.webp`, width: 1416, height: 890, alt });

export const SCREENS = {
  guestMenu: phone("guest-menu", "The guest menu on a phone at Table 4: main dishes with photos, prices and vegetarian marks"),
  guestDish: phone("guest-dish", "Pork Momo open on the guest's phone, with a choice of Regular or Large"),
  guestList: phone("guest-list", "The table's shared order list: two dishes, service charge, GST and a Send order button"),
  guestSent: phone("guest-sent", "The guest's phone after sending: staff will confirm the table in a moment"),
  guestStatus: phone("guest-status", "The guest's phone showing Pork Momo as Ready"),
  guestCalled: phonePage("guest-called", "The guest's phone: a waiter has been called and will come to Table 4"),
  ordersRequest: tablet("orders-request", "The Orders page with a first order from Table 4 waiting for Accept or Decline"),
  ordersCall: tabletPage("orders-call", "The Orders page showing Table 4 calling a waiter, with a Done button"),
  kitchenNew: tablet("kitchen-new", "The kitchen screen with Table 4's two dishes in the New column"),
  kitchenReady: tablet("kitchen-ready", "The kitchen screen with Table 4's Pork Momo in the Ready column"),
  bar: tablet("bar", "The bar screen with drinks in New, Preparing and Ready columns"),
  payment: phone("payment", "Recording a payment of Nu. 494.50 on a waiter's phone: one person pays or split the bill, in cash or with a bank app"),
  transactions: tablet("transactions", "The Transactions page: every payment with its table, amount and how it was paid"),
  dashboard: laptop("dashboard", "The dashboard for a month of sample sales: revenue, orders, busiest hour, revenue by day and best sellers"),
  tables: laptop("tables", "The Tables page with twelve tables, each with its own QR card"),
  menuSetup: laptop("menu-setup", "The Menu page: categories on the left, dishes with photos, prices and a Sold out button"),
  takeaway: tablet("takeaway", "A new takeaway order for Pema: three dishes, pick up, and the total"),
  split: tablet("split", "A bill of Nu. 621 split between two people, each with their own way to pay"),
  staff: laptop("staff", "The Staff page: a bar, a kitchen and two waiter accounts", 1128),
  settings: laptop("settings", "Settings: GST and service charge in percent, and a place for the bank's payment QR", 1128),
  qrCard: {
    src: "/landing/qr-card.webp",
    width: 760,
    height: 1073,
    alt: "A printed QR card for Table 4: open the camera, scan the QR, tap the link",
  } satisfies Screen,
} as const;

export const CLIPS = {
  guest: { kind: "phone", src: "/landing/guest.mp4", poster: phonePage("guest-start", SCREENS.guestMenu.alt) },
  kitchen: { kind: "tablet", src: "/landing/kitchen.mp4", poster: tabletPage("kitchen-start", SCREENS.kitchenNew.alt) },
  callGuest: { kind: "phone", src: "/landing/call-guest.mp4", poster: SCREENS.guestCalled },
  callStaff: { kind: "tablet", src: "/landing/call-staff.mp4", poster: SCREENS.ordersCall },
} as const;
