import { getCurrentUser } from "@/lib/auth";
import { copyStatus, type CopiedSheet } from "@/lib/dashboard/copy";
import { isAdmin } from "@/lib/roles";
import { CopySheetButton } from "./copy-button";

const ago = (iso: string | null) => { if (!iso) return "never"; const m = Math.round((Date.now() - Date.parse(iso)) / 60_000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };

/** How Gold Aces' database copy of the sheet stands, and the button that copies it now (the page itself still reads the sheet). */
export async function CopyBar({ sheet }: { sheet: CopiedSheet }) {
  const me = await getCurrentUser();
  if (!me || !isAdmin(me.role)) return null; // the copy is the Super Admin's and the Admins' job
  const s = await copyStatus(sheet).catch(() => null);
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 text-xs text-muted-foreground">
      {s === null ? <span>Gold Aces could not read its copy of this sheet (has migration 80 been applied?).</span>
        : s.tabs === 0 ? <span>Not copied to the database yet.</span>
        : <span>Copied to the database {ago(s.latest)} · {s.tabs} tabs, {s.rows.toLocaleString("en-PH")} rows{s.failing > 0 && <span className="text-destructive"> · {s.failing} tab{s.failing === 1 ? "" : "s"} with a problem</span>}</span>}
      <CopySheetButton sheet={sheet} />
    </div>
  );
}
