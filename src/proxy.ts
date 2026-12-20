import { NextResponse, type NextRequest } from "next/server";

/**
 * Employee app (/app/*) gate: with neither an email session cookie nor the
 * staff phone+PIN cookie, send people to the employee sign-in — not the admin
 * magic-link page. Token validity is still checked server-side in requireViewer.
 */
export function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (pathname === "/app/login") return NextResponse.next();
  const hasStaff = req.cookies.has("cb_staff");
  const hasSession = req.cookies.getAll().some((c) => /authjs\.session-token|next-auth\.session-token/.test(c.name));
  if (!hasStaff && !hasSession) {
    const url = req.nextUrl.clone();
    url.pathname = "/app/login";
    url.search = "";
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = { matcher: ["/app/:path*"] };
