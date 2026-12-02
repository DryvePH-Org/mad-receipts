import { cn } from "@/lib/utils";

/**
 * The MAD logo (Manila Auto Display), drawn in dark ink on a light page and in white on a dark one (the page's theme decides). The whole logo
 * (the side menu, the login page) says Manila Auto Display itself; `mark` (the phone header, where there is little room) shows only the car,
 * with a small "Powered by Dryve" beside it. Elsewhere "Powered by Dryve" is its own line (`PoweredBy`), at the foot of the menu or the page,
 * so the logo keeps to the height of the bar it sits in.
 */
export function Brand({ className, mark = false }: { className?: string; mark?: boolean }) {
  const art = mark ? "mark" : "logo";
  const size = mark ? "h-7" : "h-11";
  const logo = (
    <span className={cn("flex shrink-0", !mark && className)}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={`/brand/mad-${art}-dark.png`} alt="Manila Auto Display" className={cn(size, "w-auto shrink-0 dark:hidden")} />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={`/brand/mad-${art}-light.png`} alt="" aria-hidden className={cn(size, "hidden w-auto shrink-0 dark:block")} />
    </span>
  );
  if (!mark) return logo;
  return (
    <span className={cn("flex items-center gap-3", className)}>
      {logo}
      <PoweredBy small className="border-l pl-3" />
    </span>
  );
}

/** "Powered by" and the Dryve logo. Dryve's blue is hard to read on a dark page, so there the logo sits on a small white tag. */
export function PoweredBy({ className, small = false }: { className?: string; small?: boolean }) {
  return (
    <span className={cn("flex items-center gap-1.5 text-muted-foreground", className)}>
      <span className={cn("leading-none tracking-wide", small ? "text-[10px]" : "text-[11px]")}>Powered by</span>
      <span className="flex shrink-0 rounded-sm dark:bg-white">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/dryve-logo.png" alt="Dryve" className={cn("w-auto shrink-0", small ? "h-5" : "h-6")} />
      </span>
    </span>
  );
}
