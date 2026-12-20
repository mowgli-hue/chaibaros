"use client";

import { useActionState, useState } from "react";
import { staffLogin } from "@/actions/staff-app";

export function LoginForm() {
  const [state, action, pending] = useActionState(staffLogin, undefined);
  const [identifier, setIdentifier] = useState("");
  return (
    <form action={action} className="space-y-5">
      <div>
        <label className="block text-[13px] font-medium text-[#6b5b4d] mb-1.5" htmlFor="identifier">Mobile number</label>
        <input id="identifier" name="identifier" type="tel" inputMode="tel" autoComplete="tel" placeholder="604 555 0123" required value={identifier} onChange={(e) => setIdentifier(e.target.value)} className="w-full rounded-xl border border-[#e2d9cd] bg-white px-4 py-4 text-[18px] outline-none focus:border-[#5b3a1e] focus:ring-2 focus:ring-[#5b3a1e]/15" />
      </div>
      <div>
        <label className="block text-[13px] font-medium text-[#6b5b4d] mb-1.5" htmlFor="pin">PIN</label>
        <input id="pin" name="pin" type="password" inputMode="numeric" pattern="\d{4,6}" autoComplete="current-password" placeholder="••••" required className="w-full rounded-xl border border-[#e2d9cd] bg-white px-4 py-4 text-[22px] tracking-[0.4em] outline-none focus:border-[#5b3a1e] focus:ring-2 focus:ring-[#5b3a1e]/15" />
      </div>
      {state?.error && <div className="rounded-xl bg-red-50 border border-red-200 text-red-900 px-4 py-3 text-[15px]">{state.error}</div>}
      <button disabled={pending} className="w-full rounded-xl bg-[#5b3a1e] text-white text-[17px] font-semibold py-4 disabled:opacity-60">{pending ? "Signing in…" : "Sign in"}</button>
    </form>
  );
}
