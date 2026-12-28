import { chromium, devices } from "playwright";
const BASE = "http://localhost:3000";
const log = (...a) => console.log("•", ...a);
const browser = await chromium.launch();

// ---------- Admin: sign in via console magic link, add a team member ----------
const admin = await browser.newContext();
const ap = await admin.newPage();
await ap.goto(`${BASE}/login`);
await ap.fill('input[name="email"]', "mowgli@junglelabsworld.com");
await ap.click('button[type="submit"], button:has-text("sign-in link")');
await ap.waitForTimeout(1500);
const fs = await import("node:fs");
const logTxt = fs.readFileSync("/tmp/next.log", "utf8");
const links = [...logTxt.matchAll(/https?:\/\/localhost:3000\/api\/auth\/callback\/resend\?[^\s]+/g)].map((m) => m[0]);
const link = links.at(-1);
if (!link) throw new Error("no magic link in log");
await ap.goto(link);
await ap.waitForURL(/dashboard/);
log("admin signed in");

await ap.goto(`${BASE}/staff`);
await ap.fill('form[action] input[name="name"]', "Test Barista");
await ap.fill('input[name="phone"]', "604 555 0199");
await ap.fill('input[name="pin"]', "2468");
await ap.fill('input[name="position"]', "Barista");
await ap.click('button:has-text("Add to team")');
await ap.waitForLoadState("networkidle");
const staffHtml = await ap.content();
if (!staffHtml.includes("Test Barista")) throw new Error("new member not listed");
log("admin added Test Barista (phone + PIN, no email)");

// ---------- Employee: phone + PIN on a phone ----------
const phone = await browser.newContext({ ...devices["iPhone 13"] });
const p = await phone.newPage();
await p.goto(`${BASE}/app`);
await p.waitForURL(/\/app\/login/);
log("unauthenticated /app → /app/login");
await p.fill('#identifier', "6045550199");
await p.fill('#pin', "0000");
await p.click('button:has-text("Sign in")');
await p.waitForSelector("text=isn't right");
log("wrong PIN rejected");
await p.fill('#pin', "2468");
await p.click('button:has-text("Sign in")');
await p.waitForSelector("text=Where are you working?");
await p.screenshot({ path: "/tmp/s1_clock.png", fullPage: true });
log("staff signed in → Clock screen");

// clock in at the default store
const storeName = await p.locator('button[aria-pressed="true"] div').first().innerText();
await p.click('button:has-text("Clock in")');
await p.waitForSelector("text=On the clock");
log("clocked in at", storeName);
await p.screenshot({ path: "/tmp/s2_onclock.png", fullPage: true });

// availability
await p.goto(`${BASE}/app/availability`);
await p.check('input[name="on_1"]'); await p.fill('input[name="from_1"]', "09:00"); await p.fill('input[name="to_1"]', "15:00");
await p.check('input[name="on_6"]');
await p.fill('textarea[name="note"]', "Exams Dec 22");
await p.click('button:has-text("Save availability")');
await p.waitForSelector("text=Saved. Your manager");
await p.screenshot({ path: "/tmp/s3_avail.png", fullPage: true });
log("availability saved");

// report a problem
await p.goto(`${BASE}/app/report`);
await p.fill('input[name="title"]', "Grinder not working");
await p.fill('textarea[name="details"]', "Makes a loud noise and stops after 2 seconds.");
await p.check('input[name="urgent"]');
await p.click('button:has-text("Send to manager")');
await p.waitForSelector("text=Sent. Your manager");
await p.screenshot({ path: "/tmp/s4_report.png", fullPage: true });
log("problem reported");

// clock out
await p.goto(`${BASE}/app`);
await p.selectOption('select[name="breakMin"]', "15");
await p.click('button:has-text("Clock out")');
await p.waitForSelector("text=Where are you working?");
log("clocked out");

// staff cannot open admin pages
const r = await p.goto(`${BASE}/dashboard`);
log("staff hitting /dashboard →", p.url());

// ---------- Admin: problems inbox ----------
await ap.goto(`${BASE}/issues?location=all`);
await ap.waitForSelector("text=Grinder not working");
const badge = await ap.locator('a[href^="/issues"] span').first().innerText().catch(() => "?");
log("admin Problems nav badge:", badge);
await ap.screenshot({ path: "/tmp/a1_issues.png", fullPage: true });
await ap.click('button:has-text("on it")');
await ap.waitForSelector("text=Being handled");
await ap.fill('input[name="note"]', "Reset the breaker, running fine");
await ap.click('button:has-text("Resolved")');
await ap.waitForSelector("text=No open problems");
log("admin took + resolved it");

// staff sees resolution
await p.goto(`${BASE}/app/report`);
await p.waitForSelector("text=Reset the breaker");
await p.screenshot({ path: "/tmp/s5_resolved.png", fullPage: true });
log("staff sees resolution note");

// mail/push recipients in log
const log2 = fs.readFileSync("/tmp/next.log", "utf8");
log("manager notification emails in log:", (log2.match(/subject=\[Chai Bar OS\] URGENT/g) || []).length);

// sign out
await p.goto(`${BASE}/app/me`);
await p.click('button:has-text("Sign out")');
await p.waitForSelector("text=Team sign in");
log("staff signed out");
await browser.close();
console.log("ALL OK");
