// A small in-memory stand-in for the Supabase client, for tests: tables are lists of rows, and a query understands the filters the
// DocsBot notice and status code use (eq, neq, in, gte, lt, not ... is null, order, limit), select / update / upsert / insert, maybeSingle and await.
type Row = Record<string, unknown>;

export function fakeDb(tables: Record<string, Row[]> = {}) {
  const t = (name: string) => (tables[name] ??= []);
  const from = (name: string) => {
    const filters: ((r: Row) => boolean)[] = [];
    let op: { kind: "select" | "update" | "upsert" | "insert"; patch?: Row; conflict?: string } = { kind: "select" };
    let order: { col: string; asc: boolean } | null = null, limit = Infinity, returning = false;
    const rows = () => {
      let out = t(name).filter((r) => filters.every((f) => f(r)));
      if (order) { const { col, asc } = order; out = [...out].sort((a, b) => (String(a[col]) < String(b[col]) ? -1 : String(a[col]) > String(b[col]) ? 1 : 0) * (asc ? 1 : -1)); }
      return out.slice(0, limit);
    };
    const run = () => {
      if (op.kind === "update") { const hit = rows(); for (const r of hit) Object.assign(r, op.patch); return { data: returning ? hit.map((r) => ({ ...r })) : null, error: null }; }
      if (op.kind === "upsert") {
        const key = op.conflict ?? "id", row = op.patch!;
        const had = t(name).find((r) => r[key] === row[key]);
        if (had) Object.assign(had, row); else t(name).push({ ...row });
        return { data: null, error: null };
      }
      if (op.kind === "insert") { t(name).push({ ...op.patch }); return { data: null, error: null }; }
      const data = rows().map((r) => ({ ...r }));
      return { data, error: null, count: data.length };
    };
    const q: Record<string, unknown> = {
      select: () => { if (op.kind !== "select") returning = true; return q; },
      update: (patch: Row) => { op = { kind: "update", patch }; return q; },
      upsert: (patch: Row, o?: { onConflict?: string }) => { op = { kind: "upsert", patch, conflict: o?.onConflict }; return q; },
      insert: (patch: Row) => { op = { kind: "insert", patch }; return q; },
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
      neq: (c: string, v: unknown) => { filters.push((r) => r[c] !== v); return q; },
      in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return q; },
      gte: (c: string, v: string) => { filters.push((r) => String(r[c] ?? "") >= v); return q; },
      lt: (c: string, v: string) => { filters.push((r) => r[c] !== null && r[c] !== undefined && String(r[c]) < v); return q; },
      not: (c: string) => { filters.push((r) => r[c] !== null && r[c] !== undefined); return q; },
      order: (col: string, o?: { ascending?: boolean }) => { order = { col, asc: o?.ascending !== false }; return q; },
      limit: (n: number) => { limit = n; return q; },
      maybeSingle: async () => { const r = run(); return { data: Array.isArray(r.data) ? r.data[0] ?? null : r.data, error: null }; },
      single: async () => { const r = run(); return { data: Array.isArray(r.data) ? r.data[0] ?? null : r.data, error: null }; },
      then: (resolve: (v: unknown) => void, reject?: (e: unknown) => void) => { try { resolve(run()); } catch (e) { reject?.(e); } },
    };
    return q;
  };
  return { client: { from } as never, tables };
}
