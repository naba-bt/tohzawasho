// Takeaway is a PROTOTYPE on fake data (model.ts): an order taken on it is never saved. It stays hidden everywhere
// (the Takeaway tab, the New takeaway button, the takeaway sections on Orders, its part of the Guide, its place in
// the loading skeleton) unless NEXT_PUBLIC_TAKEAWAY_PROTOTYPE=true is set, for trying it out locally. Remove this
// flag once takeaway orders are saved by the backend.
export const TAKEAWAY_ENABLED = process.env.NEXT_PUBLIC_TAKEAWAY_PROTOTYPE === "true";
