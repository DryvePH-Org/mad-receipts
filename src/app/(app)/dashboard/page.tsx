import { redirect } from "next/navigation";
import { requireAnyModule } from "@/lib/auth";

/** The Dashboard opens on the first of its tabs the person has: Buy, Sell, then Payments. */
export default async function DashboardPage() {
  const user = await requireAnyModule("dash_buy", "dash_sell", "dash_payments");
  redirect(user.modules.includes("dash_buy") ? "/dashboard/buy" : user.modules.includes("dash_sell") ? "/dashboard/sell" : "/dashboard/payments");
}
