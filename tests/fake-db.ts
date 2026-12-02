// A small in-memory stand-in for the Supabase admin client, for the OR/CR check tests: tables are arrays of rows, and the query builder
// understands the calls the documents code makes (select, insert, upsert, update, eq, neq, in, is, lt, order, limit, single, maybeSingle).
// Only what the tests need: no joins, no text search. `log` records every write, so a test can say what was (not) written.

type Row = Record<string, unknown>;
type Filter = (r: Row) => boolean;

export interface FakeDb { tables: Record<string, Row[]>; log: { table: string; op: "insert" | "update" | "upsert"; rows: Row[]; patch?: Row }[]; admin: never }

let ids = 0;

export function fakeDb(seed: Record<string, Row[]> = {}): FakeDb {
  const tables: Record<string, Row[]> = {};
  for (const [t, rows] of Object.entries(seed)) tables[t] = rows.map((r) => ({ ...r }));
  const log: FakeDb["log"] = [];
  const table = (t: string) => (tables[t] ??= []);

  function query(t: string) {
    const filters: Filter[] = [];
    let mode: "select" | "update" | "insert" | "upsert" = "select";
    let patch: Row = {};
    let inserted: Row[] = [];
    let orderBy: { col: string; asc: boolean }[] = [];
    let max = Infinity;
    let head = false, countWanted = false;
    let returning = false;

    const run = (): { data: unknown; error: null; count?: number } => {
      if (mode === "insert" || mode === "upsert") return { data: returning ? inserted : null, error: null };
      let rows = table(t).filter((r) => filters.every((f) => f(r)));
      if (mode === "update") {
        rows.forEach((r) => Object.assign(r, patch));
        log.push({ table: t, op: "update", rows: rows.map((r) => ({ ...r })), patch });
        return { data: returning ? rows.map((r) => ({ ...r })) : null, error: null };
      }
      for (const o of [...orderBy].reverse()) rows = [...rows].sort((a, b) => { const x = String(a[o.col] ?? ""), y = String(b[o.col] ?? ""); return (x < y ? -1 : x > y ? 1 : 0) * (o.asc ? 1 : -1); });
      const count = rows.length;
      rows = rows.slice(0, max);
      return { data: head ? null : rows.map((r) => ({ ...r })), error: null, ...(countWanted ? { count } : {}) };
    };

    const q = {
      select(_cols?: string, opts?: { count?: string; head?: boolean }) { if (mode !== "select") returning = true; if (opts?.count) countWanted = true; if (opts?.head) head = true; return q; },
      insert(row: Row | Row[]) {
        mode = "insert";
        inserted = (Array.isArray(row) ? row : [row]).map((r) => ({ id: `id-${++ids}`, created_at: new Date(Date.now() + ids).toISOString(), ...r }));
        table(t).push(...inserted);
        log.push({ table: t, op: "insert", rows: inserted.map((r) => ({ ...r })) });
        return q;
      },
      upsert(row: Row, opts?: { onConflict?: string }) {
        mode = "upsert";
        const keys = (opts?.onConflict ?? "id").split(",");
        const found = table(t).find((r) => keys.every((k) => r[k] === row[k]));
        if (found) { Object.assign(found, row); inserted = [found]; } else { const r = { id: `id-${++ids}`, created_at: new Date(Date.now() + ids).toISOString(), ...row }; table(t).push(r); inserted = [r]; }
        log.push({ table: t, op: "upsert", rows: inserted.map((r) => ({ ...r })) });
        return q;
      },
      update(p: Row) { mode = "update"; patch = p; return q; },
      eq(c: string, v: unknown) { filters.push((r) => r[c] === v); return q; },
      neq(c: string, v: unknown) { filters.push((r) => r[c] !== v); return q; },
      in(c: string, vs: unknown[]) { filters.push((r) => vs.includes(r[c])); return q; },
      is(c: string, v: unknown) { filters.push((r) => (r[c] ?? null) === v); return q; },
      lt(c: string, v: unknown) { filters.push((r) => String(r[c] ?? "") < String(v)); return q; },
      gte(c: string, v: unknown) { filters.push((r) => String(r[c] ?? "") >= String(v)); return q; },
      contains(c: string, v: unknown[]) { filters.push((r) => Array.isArray(r[c]) && v.every((x) => (r[c] as unknown[]).includes(x))); return q; },
      order(c: string, o?: { ascending?: boolean }) { orderBy.push({ col: c, asc: o?.ascending !== false }); return q; },
      limit(n: number) { max = n; return q; },
      async single() { const r = run(); const rows = (Array.isArray(r.data) ? r.data : []) as Row[]; return rows.length === 1 ? { data: rows[0], error: null } : { data: null, error: { message: `expected one row, got ${rows.length}` } }; },
      async maybeSingle() { const r = run(); const rows = (Array.isArray(r.data) ? r.data : []) as Row[]; return { data: rows[0] ?? null, error: null }; },
      then(resolve: (v: unknown) => void, reject?: (e: unknown) => void) { try { resolve(run()); } catch (e) { reject?.(e); } },
    };
    orderBy = [];
    return q;
  }

  return { tables, log, admin: { from: query } as never };
}

/** A folder_files row as the database would hold it, with the defaults the migrations give. */
export const fileRow = (r: Row): Row => ({
  id: `file-${++ids}`, plate_no: "ZZT4821", drive_file_id: `drive-${ids}`, filename: `IMG_${ids}.jpg`, mime_type: "image/jpeg", size_bytes: 1000, drive_url: null,
  source: "upload", uploaded_by: "user-1", archive: null, archive_tag: null, archive_amount: null, archive_on: null, archive_note: null, stage: "in",
  read_status: "pending", read_error: null, read_at: null, doc_types: [], doc_types_source: "auto", details: {}, flags: [], confidence: null, duplicate_of: null,
  read_by: null, checked_by: null, checked_at: null, copy_chosen: null, photo_note: null,
  created_at: new Date(Date.UTC(2026, 11, 2, 1, 0, ids)).toISOString(), updated_at: new Date().toISOString(), ...r,
});

export const folderRow = (r: Row = {}): Row => ({
  plate_no: "ZZT4821", plate_display: "ZZT4821", folder_id: "folder-1", folder_name: "17 Ford Ranger (ZZT4821)", folder_url: null, location: "available",
  match_status: "linked", deal_id: null, case_type: null, case_source: "auto", candidates: [], ...r,
});
