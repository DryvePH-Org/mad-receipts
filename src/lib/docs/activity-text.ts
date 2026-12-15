import { CASE_LABELS, DOC_LABELS, type CaseType, type DocType } from "./types";

// What the car's activity history says for each thing a person did (the audit log keeps the action and a few facts). Pure, so it can be tested.

const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === "string" ? v : "");
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

export function describeActivity(action: string, afterRaw: unknown): string {
  const a = asObj(afterRaw), file = str(a.file);
  const f = file ? ` (${file})` : "";
  switch (action) {
    case "docs.upload": { const kinds = list(a.types).map((t) => DOC_LABELS[t as DocType] ?? t); return `Uploaded ${a.area === "out" ? "an OUT document" : a.area === "in" ? "an IN document" : "a photo"}${kinds.length ? `, read as ${kinds.join(" and ")}` : ""}${f}`; }
    case "docs.archive_add": return `Added a payment paper: ${str(a.tag) || "payment"}${f}`;
    case "docs.archive_remove": return `Removed a payment paper${f}`;
    case "docs.transfer_paper_add": return `Added a paper for the new owner: ${str(a.tag) || "paper"}${f}`;
    case "docs.transfer_paper_remove": return `Removed a paper of the new owner${str(a.tag) ? ` (${str(a.tag)})` : ""}${f}`;
    case "docs.sale_add": return `Added the sale${str(a.buyer) ? ` for ${str(a.buyer)}` : ""}`;
    case "docs.sale_from_ar": return `The sale was made from the uploaded AR${str(a.buyer) ? ` (${str(a.buyer)})` : ""}`;
    case "docs.payment_status": return str(a.status) ? `Set the payment status to ${str(a.status)}` : "Cleared the payment status";
    case "docs.save_details": return "Saved the details about the car";
    case "docs.approve": return list(a.missing).length ? `Approved the documents with ${list(a.missing).length} still open` : "Approved the documents";
    case "docs.move_to_sold": return list(a.missing).length ? `Moved the folder to Sold with ${list(a.missing).length} still open` : "Moved the folder to Sold";
    case "docs.handoff": return "Handed the originals off";
    case "docs.handoff_returned": return "The originals came back";
    case "docs.transfer_released": return `Marked the originals released${str(a.to) ? ` to ${str(a.to)}` : ""}`;
    case "docs.transfer_delivered": return "Marked the originals delivered to the buyer";
    case "docs.set_case": return str(a.case) === "auto" || !str(a.case) ? "Let the bot suggest the seller type" : `Chose the seller type: ${CASE_LABELS[str(a.case) as CaseType] ?? str(a.case)}`;
    case "docs.set_types": return `Changed what a photo is${f}`;
    case "docs.edit_reading": return `Corrected what the bot read${f}`;
    case "docs.accept_flag": return `Checked a warning: it is fine${f}`;
    case "docs.unaccept_flag": return `Brought a warning back${f}`;
    case "docs.turn_file": return `Turned a photo upright${f}`;
    case "docs.reset_file": return `Went back to the bot's reading${f}`;
    case "docs.remove_file": return `Removed a photo from the folder${a.afterApproval ? " after the approval" : ""}${f}`;
    case "docs.transmittal": return "Saved the transmittal receipt";
    case "docs.out_approved": return a.auto ? "Approved the OUT documents by itself: all three papers in, nothing to check" : str(a.confirmedBy) ? `Approved the OUT documents: ${str(a.confirmedBy)} confirmed it in Telegram${str(a.open) ? ` with ${str(a.open).replace(/\.$/, "")}` : ""}${str(a.note) ? ` ("${str(a.note)}")` : ""}` : "Approved the OUT documents";
    case "docs.out_bot_sent": { const n = Number(a.count) || 0; return `Sent ${n === 1 ? "an OUT photo" : `${n} OUT photos`} from Telegram${str(a.sender) ? ` (from ${str(a.sender)})` : ""}${str(a.arNumber) ? `, AR ${str(a.arNumber)}` : ""}${str(a.notes) ? `: "${str(a.notes)}"` : ""}`; }
    case "docs.out_approval_withdrawn": return "An Admin withdrew the approval of the OUT documents";
    case "docs.transfer_approved": return "Approved the papers back from the transfer";
    case "docs.transfer_approval_withdrawn": return "An Admin withdrew the approval of the papers back from the transfer";
    case "docs.admin_approval": return "An Admin withdrew the approval";
    case "docs.admin_handoff_reopen": return "An Admin reopened the handoff";
    case "docs.admin_handoff_undo": return "An Admin took the handoff back";
    case "docs.admin_handoff_edit": return "An Admin changed the handoff";
    case "docs.admin_step_back": return "An Admin took the last step back";
    case "unit.remove": return "The car was taken out of MAD";
    default: return action.replace(/^docs\./, "").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
  }
}

/** `area`: IN documents, OUT documents (after the sale) or the transfer; null for the car as a whole (shown with the IN documents). */
export type ActivityArea = "in" | "out" | "transfer";
export interface ActivityEntry { id: string; at: string; who: string; text: string; area: ActivityArea | null }

const OUT_ACTIONS = new Set(["docs.archive_add", "docs.archive_remove", "docs.sale_add", "docs.sale_from_ar", "docs.payment_status", "docs.move_to_sold", "docs.out_approved", "docs.out_approval_withdrawn", "docs.out_bot_sent"]);
const TRANSFER_ACTIONS = new Set(["docs.transfer_paper_add", "docs.transfer_paper_remove", "docs.transfer_released", "docs.transfer_delivered", "docs.handoff", "docs.handoff_returned", "docs.transmittal", "docs.transfer_approved", "docs.transfer_approval_withdrawn", "docs.admin_handoff_reopen", "docs.admin_handoff_undo", "docs.admin_handoff_edit", "docs.admin_step_back"]);
/** Which part of the car's documents an entry belongs to, so each tab shows its own history. */
export function areaOf(action: string, afterRaw: unknown): ActivityArea | null {
  if (OUT_ACTIONS.has(action)) return "out";
  if (TRANSFER_ACTIONS.has(action)) return "transfer";
  const area = asObj(afterRaw).area;
  return area === "in" || area === "out" || area === "transfer" ? area : null;
}
