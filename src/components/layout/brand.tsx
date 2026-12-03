import { cn } from "@/lib/utils";

/**
 * The company's name where its logo goes: the side menu, the login page, and (`mark`, smaller) the phone header. Text until a Gold Aces
 * logo is provided (the old MAD logo files are still in public/brand/). It takes the page's own colours, so it reads on light and dark.
 */
export function Brand({ className, mark = false }: { className?: string; mark?: boolean }) {
  return <span className={cn("flex shrink-0 items-center font-semibold tracking-tight text-foreground", mark ? "text-base" : "text-2xl", className)}>Gold Aces</span>;
}
