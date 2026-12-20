"use client";

import { useState } from "react";

/** Big tappable store buttons; submits as a hidden `locationId`. */
export function StorePicker({ stores, defaultId, name = "locationId" }: { stores: Array<{ id: string; name: string; city?: string | null }>; defaultId?: string; name?: string }) {
  const [id, setId] = useState(defaultId ?? stores[0]?.id ?? "");
  if (stores.length === 0) return <p className="text-[15px] text-red-800 mt-2">You&apos;re not assigned to a store yet — ask your manager.</p>;
  return (
    <div className="mt-2 grid gap-2" style={{ gridTemplateColumns: stores.length > 1 ? "1fr 1fr" : "1fr" }}>
      <input type="hidden" name={name} value={id} />
      {stores.map((s) => {
        const on = s.id === id;
        return (
          <button key={s.id} type="button" onClick={() => setId(s.id)} aria-pressed={on} className={`rounded-xl border px-3 py-3 text-left transition ${on ? "border-[#111827] bg-[#111827] text-white" : "border-[#d1d5db] bg-white text-[#111827]"}`}>
            <div className="text-[16px] font-semibold leading-tight">{s.name}</div>
            {s.city && <div className={`text-[12px] ${on ? "opacity-80" : "text-[#6b7280]"}`}>{s.city}</div>}
          </button>
        );
      })}
    </div>
  );
}
