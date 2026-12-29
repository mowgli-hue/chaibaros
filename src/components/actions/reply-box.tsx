"use client";

import { useState } from "react";

export function ReplyBox({ reply, subject }: { reply: string; subject: string | null }) {
  const [copied, setCopied] = useState(false);
  const gmail = `https://mail.google.com/mail/u/0/#search/${encodeURIComponent((subject ?? "").replace(/^(re|fwd?):\s*/i, "").slice(0, 80))}`;
  return (
    <details className="mt-2">
      <summary className="cursor-pointer text-[13px] font-medium text-[#374151]">Suggested reply</summary>
      <pre className="mt-2 whitespace-pre-wrap rounded-lg bg-[#f6f7f9] border border-[#e5e7eb] p-3 text-[13px] leading-relaxed font-sans">{reply}</pre>
      <div className="mt-2 flex gap-2">
        <button type="button" className="btn-secondary btn-sm" onClick={async () => { await navigator.clipboard.writeText(reply); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? "Copied" : "Copy reply"}</button>
        <a className="btn-secondary btn-sm" href={gmail} target="_blank" rel="noreferrer">Open the thread in Gmail</a>
      </div>
    </details>
  );
}
