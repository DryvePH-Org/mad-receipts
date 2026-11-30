import { cellProblems, clean, parseMoney, parseSheetDate, plateKey, rawRow } from "@/lib/dashboard/parse";
import { cleanPhone, normPlate, plateProblem } from "@/lib/sold/parse";

// The SOLD INFORMATION sheet's SOLD - FOR TRANSFER tab, read the way the sheet grokbot writes it: by column letter (A–AI), under month headings
// ("NOVEMBER 2026"), with the row's colour telling how far the transfer got (yellow: the transferred CR is back; green: released; red: needs attention). Pure.

export const SOLD_INFO_TAB = "SOLD - FOR TRANSFER";
/** The tab's id in Google, for a link that opens the sheet on one row. */
export const SOLD_INFO_TAB_GID = "2003427090";

/** Column letter → index, the grokbot's own map of the tab. */
const COL = { sales: 0, year: 1, make: 2, model: 3, plate: 4, fuel: 5, trans: 6, kms: 7, color: 8, chassis: 9, engine: 10, price: 11, target: 12, aging: 13, spareKey: 14,
  owner: 15, ownerAddress: 16, crOffice: 17, latestOr: 18, deeds: 19, status: 20, agreed: 21, dateSold: 22, buyer: 23, contact: 24, buyerAddress: 25, docStatus: 26,
  liaison: 27, coordination: 28, liaisonStatus: 29, timeline: 30, remarks: 31, needToDo: 32, daily: 33, next: 34 } as const;

export type SoldInfoState = "open" | "transferred" | "released" | "attention";

/** A row's fill as the state it stands for: yellow → the transferred CR is back, green → released to the client, red → needs attention. White, none or another colour → open. */
export function stateOfColor(hex: string | null | undefined): SoldInfoState {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(clean(hex));
  if (!m) return "open";
  const [r, g, b] = [m[1], m[2], m[3]].map((x) => parseInt(x, 16));
  if (r > 230 && g > 230 && b > 230) return "open"; // white
  if (r > 200 && g > 200 && b < g - 25 && Math.abs(r - g) < 40) return "transferred"; // yellow, light (#fff2cc) or strong (#ffff00)
  if (g > r + 15 && g > b + 15) return "released"; // green
  if (r - Math.max(g, b) >= 35) return "attention"; // red, light (#ea9999, #f4cccc) or strong (#dd7e6b, #ff0000)
  return "open";
}

const MONTH = /^(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{4})$/i;

export interface SoldInfoRow { row: Record<string, unknown>; plate: string }

/**
 * Every car row of the tab, as rows of sheet_sold_info_rows. `colors` is each row's fill (from the bridge; empty when it is not known).
 * The header rows and the month headings are not rows; a row with a car on it is kept even when its plate cannot be read (it says so).
 */
export function soldInfoRows(cells: string[][], colors: string[] = []): SoldInfoRow[] {
  const header = (cells.find((r) => r.some((c) => /^plate$/i.test(clean(c)))) ?? []).map(clean);
  const out: SoldInfoRow[] = [];
  let month: string | null = null;
  cells.forEach((r, i) => {
    const filled = r.map(clean).filter(Boolean);
    if (filled.length === 0) return;
    if (filled.length === 1 && MONTH.test(filled[0])) { const m = MONTH.exec(filled[0])!; month = `${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()} ${m[2]}`; return; }
    const c = (j: number) => clean(r[j]);
    if (/^plate$/i.test(c(COL.plate)) || r.some((x) => /^(yr model|model\/series|agreed price)$/i.test(clean(x)))) return; // the header rows
    const hasCar = !!c(COL.plate) || !!(c(COL.make) && (c(COL.model) || c(COL.chassis)));
    if (!hasCar || filled.length < 3) return;
    const year = Number(/(20\d{2})/.exec(month ?? "")?.[1]) || new Date().getFullYear();
    const plate = normPlate(c(COL.plate));
    const plateIssue = plateProblem(c(COL.plate));
    const price = parseMoney(c(COL.price)), target = parseMoney(c(COL.target)), agreed = parseMoney(c(COL.agreed)), sold = parseSheetDate(c(COL.dateSold), year);
    const color = clean(colors[i]).toLowerCase();
    const problems = [
      ...(plateIssue ? [c(COL.plate) ? `plate: ${plateIssue} ("${c(COL.plate)}")` : "no plate"] : []),
      ...cellProblems([{ label: "price", text: c(COL.price), value: price, money: true }, { label: "target", text: c(COL.target), value: target, money: true },
        { label: "agreed price", text: c(COL.agreed), value: agreed, money: true }, { label: "date sold", text: c(COL.dateSold), value: sold }]),
    ];
    out.push({
      plate,
      row: {
        row_no: i + 1, month_block: month, row_color: color === "#ffffff" ? "" : color, state: stateOfColor(color), plate_no: plateIssue ? "" : plateKey(plate),
        sales_agent: c(COL.sales).toUpperCase(), year: c(COL.year), make: c(COL.make), model: c(COL.model), fuel: c(COL.fuel), trans: c(COL.trans), color: c(COL.color),
        chassis_no: c(COL.chassis), engine_no: c(COL.engine), price, target_price: target, spare_key: c(COL.spareKey), registered_owner: c(COL.owner), owner_address: c(COL.ownerAddress),
        cr_office: c(COL.crOffice), latest_or: c(COL.latestOr), registry_of_deeds: c(COL.deeds), status: c(COL.status), agreed_price: agreed, date_sold: sold, buyer: c(COL.buyer),
        buyer_contact: cleanPhone(c(COL.contact)).value ?? "", buyer_address: c(COL.buyerAddress), doc_status: c(COL.docStatus), liaison: c(COL.liaison), liaison_coordination: c(COL.coordination),
        liaison_status: c(COL.liaisonStatus), timeline: c(COL.timeline), remarks: c(COL.remarks), need_to_do: c(COL.needToDo), daily_remarks: c(COL.daily), next_procedure: c(COL.next),
        raw: rawRow(header, r), problems,
      },
    });
  });
  return out;
}
