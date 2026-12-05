// The bill could not be shown. A bill that does not exist and a bill the person may not read give this same answer,
// so the page never says which (getReceiptData and the page both end in notFound()). Staff only reach /receipt, so the
// way back is the order page.
import Link from "next/link";
import { PRIMARY_BUTTON } from "@/components/errors/styles";
import { STAFF_HOME } from "@/lib/auth/routing";

export default function ReceiptNotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-screen px-6 text-center">
      <h1 className="text-xl font-semibold text-text">This bill could not be found</h1>
      <p className="max-w-sm text-sm text-stone-600">The link may be old, or you may not have access to it.</p>
      <Link href={STAFF_HOME} className={`${PRIMARY_BUTTON} mt-2`}>
        Back to orders
      </Link>
    </main>
  );
}
