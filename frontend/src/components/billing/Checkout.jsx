/*
 * DEMO checkout, modelled on a hosted checkout page: customer details, billing address, card, order
 * summary with simulated tax/discount/credit, trial and recurring disclosure, processing,
 * 3-D Secure authentication, success and failure with retry.
 *
 * Card safety: only the synthetic test cards listed by the server work. The typed card number,
 * expiry and CVC stay in this component; the server only receives the test card's id (plus the
 * cardholder name and expiry month/year). Real card numbers are refused before anything is sent.
 * Also used to retry a failed payment (purpose "retry") and to add a card (purpose "addCard").
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../services/api.js";
import { Ico } from "../ui.jsx";
import { billingChanged, cycleText, day, money, requestId } from "./common.jsx";

export const COUNTRIES = [["US", "United States"], ["GB", "United Kingdom"], ["CA", "Canada"], ["AU", "Australia"], ["DE", "Germany"], ["FR", "France"], ["NL", "Netherlands"], ["ES", "Spain"], ["IT", "Italy"], ["IE", "Ireland"], ["IN", "India"], ["AE", "United Arab Emirates"], ["SG", "Singapore"], ["PK", "Pakistan"]];
const digits = (s) => String(s || "").replace(/\D/g, "");
const groupCard = (s) => digits(s).slice(0, 16).replace(/(\d{4})(?=\d)/g, "$1 ");
const KIND = { new: "New subscription", reactivation: "Reactivate subscription", upgrade: "Upgrade", cycle_change: "Change billing frequency" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Expiry "MM / YY" → { m, y } when valid and in the future. */
function parseExp(s) {
  const d = digits(s);
  if (d.length !== 4) return null;
  const m = Number(d.slice(0, 2)), y = 2000 + Number(d.slice(2));
  if (m < 1 || m > 12) return null;
  return new Date(Date.UTC(y, m, 1)) > new Date() ? { m, y } : null;
}

export default function Checkout({ demo, purpose = "subscribe", plan, cycle: cycle0, user, onClose, version }) {
  const profile = demo.profile || {};
  const [cycle, setCycle] = useState(cycle0 || "monthly");
  const [form, setForm] = useState({
    email: profile.email || user?.email || "", name: profile.name || user?.name || "", company: profile.company || "",
    line1: profile.line1 || "", city: profile.city || "", postal: profile.postal || "", country: profile.country || "US",
  });
  const [methodId, setMethodId] = useState(demo.methods.find((m) => m.isDefault)?.id || "");
  const [number, setNumber] = useState("");
  const [exp, setExp] = useState("");
  const [cvc, setCvc] = useState("");
  const [holder, setHolder] = useState(profile.name || user?.name || "");
  const [promo, setPromo] = useState("");
  const [promoApplied, setPromoApplied] = useState("");
  const [trial, setTrial] = useState(false);
  const [quote, setQuote] = useState(null);
  const [quoteErr, setQuoteErr] = useState("");
  const [step, setStep] = useState("form"); // form | processing | auth | success | failed
  const [result, setResult] = useState(null);
  const [errors, setErrors] = useState({});
  const pending = useRef(null);
  const useSaved = purpose !== "addCard" && methodId;
  const testCard = useMemo(() => demo.cards.find((c) => digits(c.number) === digits(number)) || null, [number, demo.cards]);

  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape" && !["processing", "auth"].includes(step)) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step, onClose]);

  // Order summary: always computed by the server (the charge uses the same calculation).
  useEffect(() => {
    if (purpose !== "subscribe") return;
    let live = true;
    api("POST", "/billing/demo/quote", { plan: plan.key, cycle, promo: promoApplied || undefined, trial, country: form.country })
      .then((qt) => { if (live) { setQuote(qt); setQuoteErr(""); } })
      .catch((e) => { if (live) { setQuoteErr(e.message); if (e.code === "bad_promo") setPromoApplied(""); } });
    return () => { live = false; };
  }, [purpose, plan, cycle, promoApplied, trial, form.country]);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const due = purpose === "retry" ? demo.due?.amountCents ?? 0 : quote?.total ?? 0;

  function validate() {
    const e = {};
    if (purpose === "subscribe") {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)) e.email = "Enter a valid email.";
      if (!form.name.trim()) e.name = "Enter the billing name.";
      if (!form.line1.trim()) e.line1 = "Enter the address.";
      if (!form.city.trim()) e.city = "Enter the city.";
      if (!form.postal.trim()) e.postal = "Enter the postal code.";
    }
    if (!useSaved) {
      if (digits(number).length < 16) e.number = "Enter a card number.";
      else if (!testCard) e.number = "Demo mode only accepts the test cards listed below. Never enter a real card.";
      if (!parseExp(exp)) e.exp = "Enter a future expiry (MM / YY).";
      if (!/^\d{3,4}$/.test(cvc)) e.cvc = "Enter the 3-digit security code.";
      if (!holder.trim()) e.holder = "Enter the name on the card.";
    }
    setErrors(e);
    return !Object.keys(e).length;
  }

  async function submit(authResult) {
    if (!authResult && !validate()) return;
    setStep("processing");
    const card = useSaved ? { methodId } : { cardId: testCard.id, holder: holder.trim(), expMonth: parseExp(exp).m, expYear: parseExp(exp).y };
    const body = purpose === "subscribe"
      ? { plan: plan.key, cycle, trial, promo: promoApplied || undefined, ...card, profile: { ...form, email: form.email.trim() }, version }
      : purpose === "retry" ? { ...card, version } : { ...card, makeDefault: true };
    const action = purpose === "subscribe" ? "checkout" : purpose === "retry" ? "retryPayment" : "addMethod";
    // Same attempt, same request id: if the connection drops after the server charged, retrying
    // returns the stored result instead of charging again. A new attempt (or a different card) gets a new id.
    const sig = JSON.stringify([action, body, authResult || null]);
    if (pending.current?.sig !== sig) pending.current = { sig, rid: requestId() };
    try {
      const [r] = await Promise.all([api("POST", "/billing/demo/" + action, { ...body, authResult, requestId: pending.current.rid }), sleep(900)]);
      pending.current = null;
      if (r.requiresAction) { setStep("auth"); return; }
      setResult(r);
      setStep(r.ok ? "success" : "failed");
      billingChanged();
    } catch (e) {
      if (e.code !== "offline") pending.current = null;
      setResult({ ok: false, message: e.message, code: e.code });
      setStep("failed");
      if (e.code === "stale") billingChanged();
    }
  }

  const title = purpose === "retry" ? "Pay the outstanding invoice" : purpose === "addCard" ? "Add a payment method" : `${KIND[quote?.kind] || "Subscribe"}: ${plan.name}`;
  const payLabel = purpose === "addCard" ? "Save card" : due > 0 ? `Pay ${money(due)}` : trial || quote?.trial ? "Start trial" : "Confirm";

  return (
    <div className="dlg co-dlg" role="dialog" aria-modal="true" aria-label={title}>
      <div className="co">
        <div className="co-test" role="note"><Ico name="eye" /> TEST MODE · simulated payment. Use the test cards below; never enter a real card. Nothing is charged.</div>
        <button className="co-x iconbtn" type="button" aria-label="Close checkout" onClick={onClose} disabled={["processing", "auth"].includes(step)}><Ico name="x" /></button>

        {step === "success" && <Success purpose={purpose} result={result} plan={plan} onClose={onClose} />}
        {step === "failed" && (
          <div className="co-state">
            <div className="co-icon bad"><Ico name="x" /></div>
            <h3>{purpose === "addCard" ? "Card not added" : "Payment failed"}</h3>
            <p>{result?.message || "The payment couldn’t be completed."}</p>
            <p className="muted bl-small">Nothing was charged. {result?.code === "stale" ? "The page was refreshed with the latest subscription." : "Try again, or use a different card."}</p>
            <div className="co-acts">
              <button className="btn ghost" type="button" onClick={onClose}>Close</button>
              {result?.code !== "stale" && <button className="btn" type="button" onClick={() => { setMethodId(""); setNumber(""); setStep("form"); }}>Use a different card</button>}
              {result?.code !== "stale" && <button className="btn primary" type="button" onClick={() => setStep("form")}>Try again</button>}
            </div>
          </div>
        )}
        {step === "auth" && (
          <div className="co-state">
            <div className="co-bank"><b>Demo Bank</b><span>Secure verification</span></div>
            <h3>Confirm {purpose === "addCard" ? "your card" : `a payment of ${money(due)}`}</h3>
            <p>Your bank is asking you to confirm this {purpose === "addCard" ? "card" : "payment"} to <b>KREO</b>. In a real payment this would happen in your banking app.</p>
            <div className="co-acts">
              <button className="btn" type="button" onClick={() => submit("fail")}>Fail authentication</button>
              <button className="btn primary" type="button" onClick={() => submit("approve")}>Complete authentication</button>
            </div>
          </div>
        )}
        {step === "processing" && (
          <div className="co-state" aria-live="polite">
            <div className="co-spin" aria-hidden="true" />
            <h3>Processing {purpose === "addCard" ? "card" : "payment"}…</h3>
            <p className="muted">Don’t close this window.</p>
          </div>
        )}

        {step === "form" && (
          <div className={"co-grid" + (purpose === "addCard" ? " one" : "")}>
            <div className="co-main">
              <h2>{title}</h2>
              {purpose === "subscribe" && (
                <fieldset className="co-sec">
                  <legend>Customer</legend>
                  <div className="co-row">
                    <Field label="Email" error={errors.email}><input className="input" type="email" value={form.email} onChange={set("email")} autoComplete="email" /></Field>
                    <Field label="Billing name" error={errors.name}><input className="input" value={form.name} onChange={set("name")} autoComplete="name" /></Field>
                  </div>
                  <Field label="Company (optional)"><input className="input" value={form.company} onChange={set("company")} autoComplete="organization" /></Field>
                </fieldset>
              )}
              {purpose === "subscribe" && (
                <fieldset className="co-sec">
                  <legend>Billing address</legend>
                  <Field label="Address" error={errors.line1}><input className="input" value={form.line1} onChange={set("line1")} autoComplete="address-line1" /></Field>
                  <div className="co-row three">
                    <Field label="City" error={errors.city}><input className="input" value={form.city} onChange={set("city")} autoComplete="address-level2" /></Field>
                    <Field label="Postal code" error={errors.postal}><input className="input" value={form.postal} onChange={set("postal")} autoComplete="postal-code" /></Field>
                    <Field label="Country"><select className="input" value={form.country} onChange={set("country")} autoComplete="country">{COUNTRIES.map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select></Field>
                  </div>
                </fieldset>
              )}
              <fieldset className="co-sec">
                <legend>Payment method</legend>
                {purpose !== "addCard" && demo.methods.length > 0 && (
                  <div className="co-saved" role="radiogroup" aria-label="Saved cards">
                    {demo.methods.map((m) => (
                      <label key={m.id} className={"co-card" + (methodId === m.id ? " on" : "")}>
                        <input type="radio" name="pm" checked={methodId === m.id} onChange={() => setMethodId(m.id)} />
                        <span className="co-brand">{m.brand}</span><span>•••• {m.last4}</span><span className="muted">{String(m.expMonth).padStart(2, "0")}/{String(m.expYear).slice(-2)}</span>
                        {m.isDefault && <span className="pill line">Default</span>}
                      </label>
                    ))}
                    <label className={"co-card" + (!methodId ? " on" : "")}><input type="radio" name="pm" checked={!methodId} onChange={() => setMethodId("")} /><span>Use a new test card</span></label>
                  </div>
                )}
                {!useSaved && (
                  <>
                    <Field label="Card number" error={errors.number}>
                      <div className="co-num">
                        <input className="input" inputMode="numeric" value={number} onChange={(e) => setNumber(groupCard(e.target.value))} placeholder="4242 4242 4242 4242" autoComplete="off" name="demo-card" aria-describedby="co-cards" spellCheck={false} />
                        {testCard && <span className="co-brand in">{testCard.brand}</span>}
                      </div>
                    </Field>
                    <div className="co-row three">
                      <Field label="Expiry" error={errors.exp}><input className="input" inputMode="numeric" value={exp} onChange={(e) => { const d = digits(e.target.value).slice(0, 4); setExp(d.length > 2 ? d.slice(0, 2) + " / " + d.slice(2) : d); }} placeholder="MM / YY" autoComplete="off" name="demo-exp" /></Field>
                      <Field label="CVC" error={errors.cvc}><input className="input" inputMode="numeric" value={cvc} onChange={(e) => setCvc(digits(e.target.value).slice(0, 4))} placeholder="123" autoComplete="off" name="demo-cvc" /></Field>
                      <Field label="Name on card" error={errors.holder}><input className="input" value={holder} onChange={(e) => setHolder(e.target.value)} autoComplete="off" name="demo-holder" /></Field>
                    </div>
                    <div className="co-tests" id="co-cards">
                      <span className="muted bl-small">Test cards (click to fill · any future expiry · any CVC):</span>
                      <div className="co-chips">
                        {demo.cards.map((c) => (
                          <button key={c.id} type="button" className={"co-chip" + (testCard?.id === c.id ? " on" : "")} onClick={() => { setNumber(c.number); if (!exp) setExp("12 / 30"); if (!cvc) setCvc("123"); setErrors({}); }}>
                            <code>{c.number}</code><span>{c.label}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  </>
                )}
              </fieldset>
              {purpose !== "subscribe" && purpose === "retry" && demo.due && <p className="bl-small muted">Invoice {demo.due.invoiceNumber} · {money(demo.due.amountCents)} · grace period until {day(demo.due.graceUntil)}</p>}
              <button className="btn primary co-pay" type="button" onClick={() => submit()} disabled={purpose === "subscribe" && (!quote || Boolean(quoteErr))}><Ico name="lock" />{payLabel}</button>
              {quoteErr && <div className="co-alert" role="alert">{quoteErr}</div>}
            </div>

            {purpose === "subscribe" && (
              <aside className="co-sum" aria-label="Order summary">
                <span className="muted bl-small">Order summary</span>
                <div className="co-plan"><b>KREO {plan.name}</b><span>{cycleText(cycle)} billing</span></div>
                <div className="seg" role="group" aria-label="Billing frequency">
                  {["monthly", "yearly"].map((c) => <button key={c} type="button" className={cycle === c ? "on" : ""} aria-pressed={cycle === c} onClick={() => setCycle(c)}>{cycleText(c)}</button>)}
                </div>
                {quote ? (
                  <>
                    {quote.trialAvailable && quote.kind !== "upgrade" && (
                      <label className="bl-check"><input type="checkbox" checked={trial} onChange={(e) => setTrial(e.target.checked)} /> Start with a {plan.trialDays}-day free trial</label>
                    )}
                    <dl className="co-lines">
                      <div><dt>{plan.name} ({cycle})</dt><dd>{money(quote.trial ? 0 : quote.price)}</dd></div>
                      {quote.credit > 0 && <div><dt>Credit for unused time</dt><dd>−{money(quote.credit)}</dd></div>}
                      {quote.discount > 0 && <div><dt>Discount ({quote.promoLabel})</dt><dd>−{money(quote.discount)}</dd></div>}
                      <div><dt>Total before tax</dt><dd>{money(quote.subtotal - quote.credit - quote.discount)}</dd></div>
                      <div><dt>Tax ({quote.taxRate}% · simulated)</dt><dd>{money(quote.tax)}</dd></div>
                      <div className="tot"><dt>Due today</dt><dd>{money(quote.total)}</dd></div>
                    </dl>
                    {!quote.trial && !promoApplied && (
                      <div className="co-promo">
                        <input className="input" value={promo} onChange={(e) => setPromo(e.target.value.toUpperCase())} placeholder="Promo code" aria-label="Promo code" />
                        <button className="btn sm" type="button" disabled={!promo.trim()} onClick={() => setPromoApplied(promo.trim())}>Apply</button>
                      </div>
                    )}
                    {promoApplied && <p className="bl-small"><span className="pill good">{quote.promoLabel || promoApplied}</span> <button className="linkish" type="button" onClick={() => { setPromoApplied(""); setPromo(""); }}>Remove</button></p>}
                    {!promoApplied && !quote.trial && <p className="muted bl-small">Demo codes: {demo.promos.map((p) => p.code).join(", ")}</p>}
                    <div className="co-disclose">
                      {quote.trial
                        ? <p>Your free trial ends on <b>{day(quote.trial.endsAt)}</b>. Then you’ll be charged <b>{money(quote.recurring)}</b> {cycle === "yearly" ? "every year" : "every month"} until you cancel. Cancel before the trial ends and you won’t be charged.</p>
                        : <p>{quote.credit > 0 ? "Your new billing period starts today. " : ""}Then <b>{money(quote.recurring)}</b> {cycle === "yearly" ? "every year" : "every month"} from <b>{day(quote.renewsAt)}</b>, until you cancel.</p>}
                      <p className="muted bl-small">By confirming, you authorize KREO to charge this payment method for future payments under these terms. Cancel anytime in Settings → Plan & billing. Prices, taxes and discounts shown are illustrative.</p>
                    </div>
                  </>
                ) : !quoteErr && <div className="skel" />}
              </aside>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Field({ label, error, children }) {
  return (
    <label className={"field co-field" + (error ? " bad" : "")}>
      <span>{label}</span>
      {children}
      {error && <small className="co-err" role="alert">{error}</small>}
    </label>
  );
}

function Success({ purpose, result, plan, onClose }) {
  const p = result?.payment;
  const s = result?.subscription;
  return (
    <div className="co-state">
      <div className="co-icon ok"><Ico name="check" /></div>
      <h3>{purpose === "addCard" ? "Card added" : p && p.amountCents > 0 ? "Payment successful" : "You’re all set"}</h3>
      <p>{result?.message}</p>
      {(p || s) && (
        <dl className="bl-dl co-receipt">
          {p?.amountCents > 0 && <div><dt>Amount paid</dt><dd>{money(p.amountCents)}</dd></div>}
          {p?.invoiceNumber && <div><dt>Invoice</dt><dd>{p.invoiceNumber}</dd></div>}
          {p?.method && <div><dt>Payment method</dt><dd>{p.method}</dd></div>}
          {s && <div><dt>Plan</dt><dd>{s.planName || plan?.name} · {cycleText(s.cycle)}</dd></div>}
          {s && <div><dt>{s.status === "trialing" ? "Trial ends" : "Next renewal"}</dt><dd>{day(s.status === "trialing" ? s.trialEnd || s.periodEnd : s.periodEnd)}</dd></div>}
          {s && <div><dt>Reference</dt><dd>{s.reference}</dd></div>}
        </dl>
      )}
      <p className="muted bl-small">DEMO · simulated. No money moved and your real plan didn’t change.</p>
      <div className="co-acts"><button className="btn primary" type="button" onClick={onClose}>Done</button></div>
    </div>
  );
}
