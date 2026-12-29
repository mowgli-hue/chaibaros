import { redirect } from "next/navigation";
import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { requireViewer } from "@/lib/access";
import { Shell, PageTitle, Badge } from "@/components/shell";
import { db } from "@/db";
import { bankAccounts, bankImports, bankRules, bankTransactions, organizations } from "@/db/schema";
import { money } from "@/lib/dates";
import { CATEGORY_LABEL, INCOME_CATEGORIES, monthlySummary } from "@/lib/bank";
import { outgoingByPayee } from "@/lib/bank-review";
import { addRule, createBankAccount, deleteRule, rerunReconcile, updateTransaction, uploadStatements } from "@/actions/bank";

const CATS = Object.keys(CATEGORY_LABEL) as (keyof typeof CATEGORY_LABEL)[];

export default async function BankPage({ searchParams }: { searchParams: Promise<{ account?: string; org?: string; tab?: string; msg?: string; cat?: string; q?: string }> }) {
  const viewer = await requireViewer();
  const sp = await searchParams;
  const orgIds = viewer.isOwner || viewer.isFranchisor ? viewer.organizationIds : [];
  if (!orgIds.length) redirect("/dashboard");
  const orgs = await db.select().from(organizations).where(inArray(organizations.id, orgIds));
  const accts = await db.select().from(bankAccounts).where(inArray(bankAccounts.organizationId, orgIds)).orderBy(bankAccounts.nickname);
  const active = accts.find((a) => a.id === sp.account) ?? accts[0];
  const org = orgs.find((o) => o.id === (active?.organizationId ?? sp.org)) ?? orgs[0];
  const tab = sp.tab ?? "transactions";
  const tx = active
    ? await db.select().from(bankTransactions).where(and(eq(bankTransactions.accountId, active.id), sp.cat ? eq(bankTransactions.category, sp.cat as typeof bankTransactions.$inferSelect.category) : undefined, sp.q ? or(eq(bankTransactions.description, sp.q)) : undefined)).orderBy(desc(bankTransactions.date), desc(bankTransactions.createdAt)).limit(400)
    : [];
  const filtered = sp.q ? (await db.select().from(bankTransactions).where(eq(bankTransactions.accountId, active!.id)).orderBy(desc(bankTransactions.date))).filter((t) => t.description.toLowerCase().includes(sp.q!.toLowerCase())) : tx;
  const imports = active ? await db.select().from(bankImports).where(eq(bankImports.accountId, active.id)).orderBy(desc(bankImports.createdAt)) : [];
  const rules = await db.select().from(bankRules).where(or(isNull(bankRules.organizationId), eq(bankRules.organizationId, org.id))).orderBy(bankRules.priority);
  const summary = await monthlySummary(org.id, 6);
  const since = new Date(Date.now() - 120 * 86400e3).toISOString().slice(0, 10);
  const out = tab === "out" ? await outgoingByPayee(org.id, since) : [];
  const outTotal = out.reduce((s, r) => s + r.cents, 0);
  const outUnexplained = out.filter((r) => !r.explained).reduce((s, r) => s + r.cents, 0);
  const outByCat = Object.entries(out.reduce<Record<string, number>>((m, r) => { m[r.label] = (m[r.label] ?? 0) + r.cents; return m; }, {})).sort((a, b) => a[1] - b[1]);
  const months = [...new Set(summary.map((s) => s.month))].sort().reverse();
  const cell = (m: string, c: string) => summary.find((s) => s.month === m && s.category === c)?.cents ?? 0;
  const locs = viewer.locations.filter((l) => l.organizationId === org.id);
  const uncategorized = tx.filter((t) => t.category === "uncategorized").length;
  const unmatched = tx.filter((t) => t.category === "card_settlement" && !t.matchRef).length;
  const T = (v: string, label: string) => <a href={`/bank?account=${active?.id ?? ""}&tab=${v}`} className={`px-3 py-1.5 rounded-lg text-sm ${tab === v ? "bg-[var(--chai)] text-white" : "bg-white border border-[var(--line)]"}`}>{label}</a>;

  return (
    <Shell viewer={viewer} locationId={null}>
      <PageTitle
        title="Bank & reconciliation"
        subtitle={active ? `${org.name} · ${active.bankName} ${active.nickname}${active.last4 ? ` ···${active.last4}` : ""} · ${tx.length} transactions · ${uncategorized} to categorize · ${unmatched} settlements unmatched` : "Add a bank account, then upload statements (PDF or CSV)."}
        actions={<div className="flex gap-2 items-center">{accts.length > 1 && <form><select name="account" className="input !w-auto" defaultValue={active?.id} onChange={undefined}>{accts.map((a) => <option key={a.id} value={a.id}>{orgs.find((o) => o.id === a.organizationId)?.name} · {a.nickname}</option>)}</select><button className="btn-secondary btn-sm ml-1">Go</button></form>}{T("out", "Payments out")}{T("transactions", "Transactions")}{T("summary", "Monthly summary")}{T("rules", "Rules")}{T("imports", "Imports")}</div>}
      />
      {sp.msg && <div className="card !p-3 mb-4 text-sm bg-green-50 border-green-200">{sp.msg}</div>}

      <div className="grid gap-4 lg:grid-cols-4 mb-4">
        <form action={uploadStatements} className="card space-y-2" encType="multipart/form-data">
          <h2 className="font-semibold">Upload statements</h2>
          {active ? (
            <>
              <input type="hidden" name="accountId" value={active.id} />
              <input name="files" type="file" multiple accept=".pdf,.csv,text/csv,application/pdf" className="input" required />
              <button className="btn-primary w-full">Import</button>
              <p className="text-xs text-[#6b7280]">PDF statements (TD, RBC, Scotia, BMO, CIBC) or CSV from online banking. Re-uploading the same file is harmless — duplicates are skipped.</p>
            </>
          ) : <p className="text-sm text-[#6b7280]">Add an account first.</p>}
        </form>
        <form action={createBankAccount} className="card space-y-2">
          <h2 className="font-semibold">Add bank account</h2>
          <select name="organizationId" className="input" defaultValue={org.id}>{orgs.map((o) => <option key={o.id} value={o.id}>{o.name}{o.legalName ? ` (${o.legalName})` : ""}</option>)}</select>
          <div className="grid grid-cols-2 gap-2"><input name="bankName" className="input" placeholder="TD / RBC / Scotia…" required /><input name="last4" className="input" placeholder="last 4" maxLength={4} /></div>
          <input name="nickname" className="input" placeholder="e.g. KG operating" required />
          <button className="btn-secondary w-full">Add</button>
        </form>
        <div className="card lg:col-span-2">
          <h2 className="font-semibold mb-1">How matching works</h2>
          <ul className="text-sm text-[#6b7280] space-y-1">
            <li>• Every line is categorized by rules (Clover deposits, Uber/DoorDash/Skip payouts, payroll, rent, suppliers, CRA, royalty…). Fix one and tick “make a rule” — future lines follow.</li>
            <li>• Card settlements are matched to a store day’s card total (locked daily close, or the sales feed) landing 0–3 days later, within 2%. Unmatched = money you expected that didn’t arrive, or sales not in the system.</li>
            <li>• Monthly summary = income vs expense by category per entity, straight from the bank — the number your accountant and the valuation both want.</li>
          </ul>
          {active && <form action={rerunReconcile} className="mt-2"><input type="hidden" name="accountId" value={active.id} /><button className="btn-secondary btn-sm">Re-run rules & matching</button></form>}
        </div>
      </div>

      {tab === "out" && (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="card"><div className="text-[11px] font-semibold uppercase tracking-wider text-[#9ca3af]">Went out · last 120 days</div><div className="text-[24px] font-semibold mt-1">{money(-outTotal)}</div></div>
            <div className="card" style={{ borderTop: "3px solid #4338ca" }}><div className="text-[11px] font-semibold uppercase tracking-wider text-[#9ca3af]">Still unexplained</div><div className="text-[24px] font-semibold mt-1 text-[#4338ca]">{money(-outUnexplained)}</div><div className="text-[12px] text-[#6b7280]">Answer the questions on <a className="underline" href="/actions">Actions</a>; each answer becomes a rule.</div></div>
            <div className="card"><div className="text-[11px] font-semibold uppercase tracking-wider text-[#9ca3af]">Explained</div><div className="text-[24px] font-semibold mt-1 text-[#15803d]">{outTotal ? Math.round(((outTotal - outUnexplained) / outTotal) * 100) : 0}%</div><div className="text-[12px] text-[#6b7280]">of the money out has a category and a payee</div></div>
          </div>
          <div className="grid gap-4 lg:grid-cols-[1fr_2fr]">
            <div className="card"><h3 className="font-semibold text-[14px] mb-2">By category</h3><table className="table text-[13px]"><tbody>{outByCat.map(([l, c]) => <tr key={l}><td>{l}</td><td className="text-right tabular-nums">{money(-c)}</td><td className="text-right text-[#9ca3af] w-12">{outTotal ? Math.round((c / outTotal) * 100) : 0}%</td></tr>)}</tbody></table></div>
            <div className="card"><h3 className="font-semibold text-[14px] mb-2">By payee — who got the money</h3><table className="table text-[13px]"><thead><tr><th>Payee</th><th>What it is</th><th className="text-right">Payments</th><th className="text-right">Total</th><th>Last</th><th></th></tr></thead><tbody>{out.slice(0, 80).map((r, i) => <tr key={i} className={r.explained ? "" : "bg-[#eef2ff]"}><td className="font-medium">{r.payee}</td><td>{r.explained ? r.label : <span className="text-[#4338ca] font-medium">needs your answer</span>}</td><td className="text-right tabular-nums">{r.n}</td><td className="text-right tabular-nums">{money(-r.cents)}</td><td className="text-[#6b7280]">{r.last}</td><td>{r.unreviewed > 0 && r.explained && <span className="text-[11px] text-[#9ca3af]">auto</span>}</td></tr>)}</tbody></table></div>
          </div>
        </div>
      )}

      {tab === "transactions" && active && (
        <div className="card overflow-x-auto">
          <form className="flex gap-2 mb-3 items-center text-sm"><input type="hidden" name="account" value={active.id} /><input name="q" className="input !w-64" placeholder="search description" defaultValue={sp.q ?? ""} /><select name="cat" className="input !w-auto" defaultValue={sp.cat ?? ""}><option value="">all categories</option>{CATS.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}</select><button className="btn-secondary btn-sm">Filter</button></form>
          <table className="table">
            <thead><tr><th>Date</th><th>Description</th><th className="text-right">Amount</th><th>Category</th><th>Match</th><th>Edit</th></tr></thead>
            <tbody>
              {filtered.map((t) => (
                <tr key={t.id} className={t.category === "uncategorized" ? "bg-amber-50" : ""}>
                  <td className="whitespace-nowrap text-xs">{t.date}</td>
                  <td className="text-xs max-w-xs">{t.description}{t.counterparty ? <div className="text-[#6b7280]">{t.counterparty}</div> : null}</td>
                  <td className={`text-right whitespace-nowrap ${t.amountCents >= 0 ? "text-green-700" : ""}`}>{money(t.amountCents)}</td>
                  <td><Badge tone={INCOME_CATEGORIES.includes(t.category) ? "good" : t.category === "uncategorized" ? "warn" : "neutral"}>{CATEGORY_LABEL[t.category]}</Badge>{t.reviewed && <span className="text-[10px] text-[#6b7280] ml-1">✓</span>}</td>
                  <td className="text-xs">{t.matchRef ? <Badge tone={Math.abs(t.matchDeltaCents ?? 0) <= 100 ? "good" : "warn"}>{t.matchRef.split(":")[2]}{t.matchDeltaCents ? ` (${money(t.matchDeltaCents)})` : ""}</Badge> : t.category === "card_settlement" ? <Badge tone="bad">unmatched</Badge> : ""}</td>
                  <td>
                    <details><summary className="cursor-pointer text-xs text-[#6b7280]">edit</summary>
                      <form action={updateTransaction} className="flex flex-wrap gap-1 mt-1 items-center">
                        <input type="hidden" name="id" value={t.id} />
                        <select name="category" className="input !w-auto !py-1 !text-xs" defaultValue={t.category}>{CATS.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}</select>
                        <input name="counterparty" className="input !w-28 !py-1 !text-xs" defaultValue={t.counterparty ?? ""} placeholder="who" />
                        <select name="locationId" className="input !w-auto !py-1 !text-xs" defaultValue={t.locationId ?? ""}><option value="">store?</option>{locs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
                        <input name="note" className="input !w-28 !py-1 !text-xs" defaultValue={t.note ?? ""} placeholder="note" />
                        <label className="text-[10px] flex items-center gap-1"><input type="checkbox" name="makeRule" />make a rule</label>
                        <button className="btn-secondary btn-sm">Save</button>
                      </form>
                    </details>
                  </td>
                </tr>
              ))}
              {filtered.length === 0 && <tr><td colSpan={6} className="text-[#6b7280]">No transactions yet — upload a statement.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {tab === "summary" && (
        <div className="card overflow-x-auto">
          <h2 className="font-semibold mb-2">{org.name} · income vs expenses from the bank, last 6 months</h2>
          <table className="table">
            <thead><tr><th>Category</th>{months.map((m) => <th key={m} className="text-right">{m}</th>)}</tr></thead>
            <tbody>
              {(["income", "expense"] as const).map((kind) => {
                const cats = CATS.filter((c) => (kind === "income" ? INCOME_CATEGORIES.includes(c) : !INCOME_CATEGORIES.includes(c) && c !== "transfer"));
                const totals = months.map((m) => cats.reduce((a, c) => a + cell(m, c), 0));
                return (
                  <>
                    {cats.map((c) => <tr key={c}><td>{CATEGORY_LABEL[c]}</td>{months.map((m) => <td key={m} className="text-right text-xs">{cell(m, c) ? money(cell(m, c)) : ""}</td>)}</tr>)}
                    <tr key={`${kind}-total`} className="font-semibold"><td>{kind === "income" ? "Total in" : "Total out"}</td>{totals.map((v, i) => <td key={months[i]} className="text-right">{money(v)}</td>)}</tr>
                  </>
                );
              })}
              <tr className="font-semibold bg-[#f3f4f6]"><td>Net (ex transfers)</td>{months.map((m) => { const inc = CATS.filter((c) => INCOME_CATEGORIES.includes(c)).reduce((a, c) => a + cell(m, c), 0); const exp = CATS.filter((c) => !INCOME_CATEGORIES.includes(c) && c !== "transfer").reduce((a, c) => a + cell(m, c), 0); return <td key={m} className={`text-right ${inc + exp < 0 ? "text-red-700" : "text-green-700"}`}>{money(inc + exp)}</td>; })}</tr>
              <tr><td className="text-[#6b7280]">Transfers (excluded)</td>{months.map((m) => <td key={m} className="text-right text-xs text-[#6b7280]">{money(cell(m, "transfer"))}</td>)}</tr>
            </tbody>
          </table>
          {months.length === 0 && <p className="text-sm text-[#6b7280]">Nothing yet.</p>}
        </div>
      )}

      {tab === "rules" && (
        <div className="grid gap-4 lg:grid-cols-3">
          <form action={addRule} className="card space-y-2">
            <h2 className="font-semibold">Add rule</h2>
            <input type="hidden" name="organizationId" value={org.id} />
            <input name="pattern" className="input font-mono text-xs" placeholder="regex, e.g. ^SYSCO|gordon food" required />
            <select name="category" className="input">{CATS.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}</select>
            <input name="counterparty" className="input" placeholder="Counterparty label" />
            <select name="locationId" className="input"><option value="">store (optional)</option>{locs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
            <button className="btn-primary w-full">Add & re-categorize</button>
          </form>
          <div className="card lg:col-span-2 overflow-x-auto">
            <table className="table"><thead><tr><th>Pattern</th><th>Category</th><th>Counterparty</th><th>Scope</th><th></th></tr></thead>
              <tbody>{rules.map((r) => <tr key={r.id}><td className="font-mono text-xs">{r.pattern}</td><td>{CATEGORY_LABEL[r.category]}</td><td className="text-xs">{r.counterparty}</td><td>{r.organizationId ? <Badge tone="info">this entity</Badge> : <Badge>default</Badge>}</td><td>{r.organizationId && <form action={deleteRule}><input type="hidden" name="id" value={r.id} /><button className="btn-secondary btn-sm">Remove</button></form>}</td></tr>)}</tbody></table>
            <p className="text-xs text-[#6b7280] mt-2">Built-in defaults (Clover, Uber, DoorDash, Skip, Stripe, royalty, payroll, CRA, rent, suppliers, utilities…) apply after your rules.</p>
          </div>
        </div>
      )}

      {tab === "imports" && (
        <div className="card overflow-x-auto">
          <table className="table"><thead><tr><th>File</th><th>Period</th><th>Rows</th><th>New</th><th>Dupes</th><th>Opening</th><th>Closing</th><th>When</th></tr></thead>
            <tbody>{imports.map((i) => <tr key={i.id}><td>{i.fileName}</td><td className="text-xs">{i.periodStart} → {i.periodEnd}</td><td>{i.rowsTotal}</td><td>{i.rowsNew}</td><td>{i.rowsDuplicate}</td><td>{i.openingBalanceCents != null ? money(i.openingBalanceCents) : ""}</td><td>{i.closingBalanceCents != null ? money(i.closingBalanceCents) : ""}</td><td className="text-xs">{i.createdAt.toLocaleString("en-CA")}</td></tr>)}{imports.length === 0 && <tr><td colSpan={8} className="text-[#6b7280]">No imports yet.</td></tr>}</tbody></table>
        </div>
      )}
    </Shell>
  );
}
