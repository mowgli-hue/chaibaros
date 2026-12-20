import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { STAFF_COOKIE, userFromStaffToken } from "@/lib/staff-session";
import { LoginForm } from "./form";

export default async function StaffLogin() {
  const t = (await cookies()).get(STAFF_COOKIE)?.value;
  if (t && (await userFromStaffToken(t))) redirect("/app");
  return (
    <div className="min-h-dvh bg-[#f4f5f7] text-[#111827] flex flex-col max-w-lg mx-auto px-6 pt-[max(env(safe-area-inset-top),56px)] pb-10 md:justify-center md:pt-0">
      <div className="mb-10">
        <div className="text-[13px] text-[#6b7280]">The Chai Bar</div>
        <h1 className="text-[32px] font-semibold tracking-tight leading-tight">Team sign in</h1>
      </div>
      <LoginForm />
      <p className="mt-auto pt-10 text-center text-[13px] text-[#6b7280]">No PIN yet? Ask your manager — they set it up in a minute.</p>
    </div>
  );
}
