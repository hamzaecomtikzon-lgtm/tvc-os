/*
 * Payment history: totals (failed payments never count as collected), search, filters, pagination,
 * CSV export, a details panel with refunds, and sample invoices/receipts as downloadable HTML.
 * Works for DEMO records and real provider records (real ones open the provider's receipt instead).
 */
import { useMemo, useState } from "react";
import { useApp } from "../../context/app.js";
import { api } from "../../services/api.js";
import { Dialog, Empty, Ico } from "../ui.jsx";
import { PAY_STATUS, Pill, cycleText, dateTime, day, money } from "./common.jsx";
import { BRAND } from "../../lib/brand.js";

const PAGE = 10;
const KINDS = [["", "All types"], ["new", "New subscription"], ["renewal", "Renewal"], ["upgrade", "Upgrade"], ["cycle_change", "Frequency change"], ["reactivation", "Reactivation"], ["retry", "Payment retry"], ["trial_conversion", "Trial conversion"]];
const STATUSES = [["", "All statuses"], ["paid", "Paid"], ["failed", "Failed"], ["partially_refunded", "Partially refunded"], ["refunded", "Refunded"], ["pending", "Pending"]];
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function download(name, type, text) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportCsv(rows) {
  const cols = [["Date", (p) => p.paidAt || p.createdAt], ["Invoice", (p) => p.invoiceNumber], ["Reference", (p) => p.reference], ["Type", (p) => p.kindLabel], ["Plan", (p) => p.planName], ["Cycle", (p) => p.cycle],
    ["Status", (p) => PAY_STATUS[p.status]?.[1] || p.status], ["Method", (p) => p.method], ["Subtotal", (p) => p.subtotalCents / 100], ["Credit", (p) => p.creditCents / 100], ["Discount", (p) => p.discountCents / 100],
    ["Tax", (p) => p.taxCents / 100], ["Total", (p) => p.amountCents / 100], ["Collected", (p) => p.collectedCents / 100], ["Refunded", (p) => p.refundedCents / 100], ["Net", (p) => p.netCents / 100],
    ["Period start", (p) => p.periodStart], ["Period end", (p) => p.periodEnd], ["Failure reason", (p) => p.failureReason]];
  const cell = (v) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const csv = [cols.map((c) => c[0]).join(","), ...rows.map((p) => cols.map((c) => cell(c[1](p))).join(","))].join("\n");
  download(`${BRAND}-demo-payments-${new Date().toISOString().slice(0, 10)}.csv`, "text/csv", csv);
}

/** A sample invoice or receipt as a standalone HTML file, clearly marked as a DEMO sample. */
function sampleDoc(p, profile, kind) {
  const line = (l, v) => `<tr><td>${esc(l)}</td><td class="r">${esc(v)}</td></tr>`;
  const addr = [profile.company, profile.name, profile.line1, profile.line2, [profile.city, profile.state, profile.postal].filter(Boolean).join(" "), profile.country, profile.taxId && "Tax ID: " + profile.taxId].filter(Boolean).map(esc).join("<br>");
  const title = kind === "receipt" ? "Receipt" : "Invoice";
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title} ${esc(p.invoiceNumber)} (SAMPLE)</title><style>
body{font:14px/1.5 system-ui,sans-serif;color:#111;max-width:720px;margin:40px auto;padding:0 24px}h1{margin:0 0 4px}.muted{color:#666}
.demo{border:2px dashed #c33;color:#c33;padding:8px 12px;font-weight:700;margin:16px 0;text-align:center}
table{width:100%;border-collapse:collapse;margin-top:16px}td{padding:8px 0;border-bottom:1px solid #eee}.r{text-align:right}.tot td{font-weight:700;border-top:2px solid #111}
.grid{display:flex;justify-content:space-between;gap:24px;margin-top:24px}</style></head><body>
<div class="demo">SAMPLE — DEMO. Not a real ${title.toLowerCase()}. No payment was made.</div>
<h1>${BRAND}</h1><div class="muted">${title} ${esc(p.invoiceNumber)} · ${esc(dateTime(p.paidAt || p.createdAt))}</div>
<div class="grid"><div><b>Billed to</b><br>${addr || "—"}</div><div class="r"><b>Status</b><br>${esc(PAY_STATUS[p.status]?.[1] || p.status)}<br><span class="muted">${esc(p.reference || "")}</span></div></div>
<table>${line(`${BRAND} ${p.planName} · ${cycleText(p.cycle)}${p.periodStart ? ` (${day(p.periodStart)} – ${day(p.periodEnd)})` : ""}`, money(p.subtotalCents))}
${p.creditCents ? line("Credit for unused time", "−" + money(p.creditCents)) : ""}${p.discountCents ? line(`Discount${p.promoCode ? " (" + p.promoCode + ")" : ""}`, "−" + money(p.discountCents)) : ""}
${line(`Tax (${p.taxRate ?? 0}%, simulated)`, money(p.taxCents))}<tr class="tot"><td>Total</td><td class="r">${esc(money(p.amountCents))}</td></tr>
${kind === "receipt" ? line("Amount paid" + (p.method ? " · " + p.method : ""), money(p.collectedCents)) : ""}
${(p.refunds || []).map((r) => line(`Refund ${day(r.at)}${r.reason ? " · " + r.reason : ""}`, "−" + money((r.amount ?? r.amountCents)))).join("")}
${p.refundedCents ? line("Net", money(p.netCents)) : ""}</table>
<p class="muted">Simulated tax and prices are illustrative only. Generated by ${BRAND} demo billing.</p></body></html>`;
}

export function PaymentHistory({ view, onRefund, refundBusy }) {
  const { toast } = useApp();
  const isDemo = view.isDemo;
  const pays = view.payments || [];
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [kind, setKind] = useState("");
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState(null);
  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return pays.filter((p) => (!status || p.status === status) && (!kind || p.kind === kind)
      && (!s || [p.invoiceNumber, p.reference, p.planName, p.kindLabel, p.method, p.failureReason].some((v) => String(v || "").toLowerCase().includes(s))));
  }, [pays, q, status, kind]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const pg = Math.min(page, pages - 1);
  const shown = rows.slice(pg * PAGE, pg * PAGE + PAGE);
  const totals = isDemo ? view.demo.totals : null;
  const detail = open && pays.find((p) => p.id === open);

  const receipt = async (p) => {
    try { const r = await api("GET", "/billing/receipt/" + p.id); window.open(r.url, "_blank", "noopener"); } catch (e) { toast(e.message); }
  };

  return (
    <section className="card2">
      <div className="h"><h3>Payment history</h3><p>{isDemo ? "Simulated payments (DEMO). Failed payments are listed but never counted as collected." : "Payments, failed payments and refunds reported by the payment provider."}</p></div>
      {totals && (
        <div className="bl-stats">
          <div><span>Collected</span><b>{money(totals.collectedCents)}</b></div>
          <div><span>Refunded</span><b>{money(totals.refundedCents)}</b></div>
          <div><span>Net</span><b>{money(totals.netCents)}</b></div>
          <div><span>Failed payments</span><b>{totals.failedCount}</b></div>
        </div>
      )}
      {!pays.length ? <Empty title="No payments yet">{view.provider || isDemo ? "Payments appear here after the first checkout." : "Nothing has been charged."}</Empty> : (
        <>
          <div className="bl-filters">
            <input className="input" type="search" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} placeholder="Search invoice, reference, plan…" aria-label="Search payments" />
            <select className="input" value={status} onChange={(e) => { setStatus(e.target.value); setPage(0); }} aria-label="Filter by status">{STATUSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
            {isDemo && <select className="input" value={kind} onChange={(e) => { setKind(e.target.value); setPage(0); }} aria-label="Filter by type">{KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>}
            <button className="btn sm ghost" type="button" disabled={!rows.length} onClick={() => exportCsv(rows)}><Ico name="download" />Export CSV</button>
          </div>
          {!rows.length ? <Empty title="No matching payments">Try a different search or filter.</Empty> : (
            <div className="tblwrap">
              <table className="tbl bl-pay">
                <thead><tr><th>Date</th><th>Invoice</th><th>Description</th><th>Method</th><th className="r">Total</th><th className="r">Net</th><th>Status</th><th /></tr></thead>
                <tbody>
                  {shown.map((p) => (
                    <tr key={p.id}>
                      <td>{dateTime(p.paidAt || p.createdAt)}</td>
                      <td>{p.invoiceNumber || <span className="muted">—</span>}</td>
                      <td>{p.kindLabel || p.description || p.plan}<small className="muted bl-block">{p.planName}{p.cycle ? " · " + cycleText(p.cycle) : ""}</small>{p.failureReason ? <small className="bl-fail">{p.failureReason}</small> : null}</td>
                      <td>{p.method || <span className="muted">—</span>}</td>
                      <td className="r">{money(p.amountCents, p.currency)}</td>
                      <td className="r">{p.status === "failed" ? <span className="muted">{money(0)}</span> : money(p.netCents ?? p.amountCents - (p.refundedCents || 0), p.currency)}</td>
                      <td><Pill map={PAY_STATUS} value={p.status} /></td>
                      <td className="r">
                        {isDemo ? <button className="btn sm subtle" type="button" onClick={() => setOpen(p.id)}>Details</button>
                          : p.status !== "failed" && <button className="btn sm subtle" type="button" onClick={() => receipt(p)}>Receipt</button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {pages > 1 && (
            <div className="bl-pager" role="navigation" aria-label="Payment pages">
              <button className="btn sm ghost" type="button" disabled={pg === 0} onClick={() => setPage(pg - 1)}>Previous</button>
              <span className="muted bl-small">Page {pg + 1} of {pages} · {rows.length} payments</span>
              <button className="btn sm ghost" type="button" disabled={pg >= pages - 1} onClick={() => setPage(pg + 1)}>Next</button>
            </div>
          )}
        </>
      )}
      {detail && <PaymentDetail p={detail} profile={view.demo?.profile || {}} canRefund={view.canManage} busy={refundBusy} onRefund={onRefund} onClose={() => setOpen(null)} />}
    </section>
  );
}

function PaymentDetail({ p, profile, canRefund, busy, onRefund, onClose }) {
  const left = p.collectedCents - p.refundedCents;
  const [mode, setMode] = useState(null); // null | "form"
  const [amount, setAmount] = useState((left / 100).toFixed(2));
  const [reason, setReason] = useState("Requested by customer");
  const cents = Math.round(Number(amount) * 100);
  const valid = Number.isFinite(cents) && cents > 0 && cents <= left;
  const row = (l, v) => <div><dt>{l}</dt><dd>{v}</dd></div>;
  return (
    <Dialog title={`${p.kindLabel} · ${p.invoiceNumber || "no invoice"}`} onClose={onClose} actions={mode === "form" ? (
      <><button className="btn sm ghost" type="button" onClick={() => setMode(null)}>Back</button>
        <button className="btn sm primary" type="button" disabled={!valid || busy} onClick={async () => { const r = await onRefund(p, cents, reason); if (r?.ok !== false) setMode(null); }}>{busy ? "Refunding…" : `Refund ${valid ? money(cents) : ""}`}</button></>
    ) : (
      <>{p.invoiceNumber && <button className="btn sm ghost" type="button" onClick={() => download(`${p.invoiceNumber}-invoice-SAMPLE.html`, "text/html", sampleDoc(p, profile, "invoice"))}><Ico name="download" />Invoice</button>}
        {p.collectedCents > 0 && <button className="btn sm ghost" type="button" onClick={() => download(`${p.invoiceNumber}-receipt-SAMPLE.html`, "text/html", sampleDoc(p, profile, "receipt"))}><Ico name="download" />Receipt</button>}
        {canRefund && left > 0 && <button className="btn sm" type="button" onClick={() => setMode("form")}>Refund…</button>}
        <button className="btn sm primary" type="button" onClick={onClose}>Close</button></>
    )}>
      <div className="bl-demo-banner"><Ico name="eye" /> DEMO · simulated record. No money moved.</div>
      {mode === "form" ? (
        <div className="bl-refund">
          <p>Refundable: <b>{money(left)}</b> of {money(p.collectedCents)} collected.</p>
          <div className="co-row">
            <label className="field"><span>Amount (USD)</span><input className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} aria-invalid={!valid} /></label>
            <label className="field"><span>Reason</span><select className="input" value={reason} onChange={(e) => setReason(e.target.value)}>
              <option value="Requested by customer">Requested by customer</option><option value="Duplicate payment">Duplicate payment</option><option value="Service issue">Service issue</option><option value="Other">Other</option>
            </select></label>
          </div>
          <div className="bl-quick"><button className="linkish" type="button" onClick={() => setAmount((left / 100).toFixed(2))}>Full remaining amount</button> · <button className="linkish" type="button" onClick={() => setAmount((Math.floor(left / 2) / 100).toFixed(2))}>Half</button></div>
          {!valid && <small className="co-err" role="alert">Enter an amount between {money(1)} and {money(left)}.</small>}
          <p className="muted bl-small">Refunds don’t change the subscription. To end it, cancel it separately.</p>
        </div>
      ) : (
        <>
          <dl className="bl-dl bl-detail">
            {row("Status", <Pill map={PAY_STATUS} value={p.status} />)}
            {row("Transaction reference", p.reference || "—")}
            {row("Invoice number", p.invoiceNumber || "— (no invoice for a declined checkout)")}
            {row("Date", dateTime(p.paidAt || p.createdAt))}
            {row("Type", p.kindLabel)}
            {row("Plan", `${p.planName} · ${cycleText(p.cycle)}`)}
            {row("Billing period", p.periodStart ? `${day(p.periodStart)} – ${day(p.periodEnd)}` : "—")}
            {row("Payment method", p.method || "—")}
          </dl>
          <dl className="co-lines">
            <div><dt>Subtotal</dt><dd>{money(p.subtotalCents)}</dd></div>
            {p.creditCents > 0 && <div><dt>Credit for unused time</dt><dd>−{money(p.creditCents)}</dd></div>}
            {p.discountCents > 0 && <div><dt>Discount{p.promoCode ? ` (${p.promoCode})` : ""}</dt><dd>−{money(p.discountCents)}</dd></div>}
            <div><dt>Tax ({p.taxRate ?? 0}% · simulated)</dt><dd>{money(p.taxCents)}</dd></div>
            <div className="tot"><dt>Total</dt><dd>{money(p.amountCents)}</dd></div>
            <div><dt>Collected</dt><dd>{money(p.collectedCents)}</dd></div>
            {p.refundedCents > 0 && <div><dt>Refunded</dt><dd>−{money(p.refundedCents)}</dd></div>}
            <div className="tot"><dt>Net</dt><dd>{money(p.netCents)}</dd></div>
          </dl>
          {p.failureReason && <div className="hint warn" role="note">Failure reason: {p.failureReason}{p.failureCode ? ` (${p.failureCode})` : ""}</div>}
          {p.refunds?.length > 0 && (
            <>
              <h4 className="bl-h4">Refunds</h4>
              <ul className="bl-refunds">{p.refunds.map((r, i) => <li key={r.id || i}><span>{dateTime(r.at)}</span><span className="muted">{r.reason || ""}</span><b>−{money((r.amount ?? r.amountCents))}</b></li>)}</ul>
            </>
          )}
        </>
      )}
    </Dialog>
  );
}
