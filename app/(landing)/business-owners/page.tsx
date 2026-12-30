import { redirect } from "next/navigation";

/** An old address without a page of its own. What it was meant for is on the page for restaurants. */
export default function BusinessOwnersPage() {
  redirect("/restaurants");
}
