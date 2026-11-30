import { redirect } from "next/navigation";

/** The old Sales and transfers list (removed 30 Nov 2026: the SOLD INFORMATION sheet is the list, in Sold information). Old links land there. */
export default function TransfersPage() {
  redirect("/sold-info");
}
