import { chromium } from "playwright";
import fs from "node:fs";
const BASE = "http://localhost:3000";
const log = (...a) => console.log("•", ...a);
const browser = await chromium.launch();

async function signIn(email) {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  const p = await ctx.newPage();
  await p.goto(`${BASE}/login`);
  await p.fill('input[name="email"]', email);
  await p.click('button[type="submit"], button:has-text("sign-in link")');
  await p.waitForTimeout(1500);
  const logTxt = fs.readFileSync("/tmp/next.log", "utf8");
  const links = [...logTxt.matchAll(/https?:\/\/localhost:3000\/api\/auth\/callback\/resend\?[^\s]+/g)].map((m) => m[0]);
  const link = links.at(-1);
  if (!link) throw new Error("no magic link in log");
  await p.goto(link);
  await p.waitForSelector("aside nav", { timeout: 15000 });
  return p;
}

// Owner
const o = await signIn("mowgli@junglelabsworld.com");
log("owner signed in → Today");
await o.screenshot({ path: "/tmp/admin-today.png", fullPage: true });
const navText = await o.locator("aside nav").innerText();
log("owner nav:", navText.replace(/\n+/g, " · "));
for (const must of ["Today", "Orders", "Schedule", "Team", "Problems", "Bank", "Stores", "Brand"]) if (!navText.includes(must)) throw new Error(`owner nav missing ${must}`);

// Store switch persists via cookie
const sel = o.locator("aside select");
const opts = await sel.locator("option").allTextContents();
log("stores:", opts.join(" | "));
await sel.selectOption({ index: 1 });
await o.waitForTimeout(1500);
await o.goto(`${BASE}/orders`);
await o.waitForSelector("aside nav");
const chosen = await o.locator("aside select").inputValue();
const cookieLoc = (await o.context().cookies()).find((c) => c.name === "cb_loc")?.value;
if (chosen !== cookieLoc) throw new Error(`store did not persist: ${chosen} vs ${cookieLoc}`);
log("store choice persisted across pages via cookie");

// Team page
await o.goto(`${BASE}/staff?location=${chosen}`);
await o.waitForSelector("aside nav");
const team = await o.locator("main").innerText();
if (!/Team ·/.test(team)) throw new Error("team page missing title");
log("team page:", team.split("\n").slice(0, 3).join(" / "));
await o.screenshot({ path: "/tmp/admin-team.png", fullPage: true });
await o.goto(`${BASE}/staff?location=${chosen}&add=1`);
await o.fill('input[name="name"]', "Harman Test");
await o.fill('input[name="phone"]', "604 555 0177");
await o.fill('input[name="pin"]', "0177");
await o.fill('input[name="position"]', "Tablets");
await o.selectOption('form select[name="role"]', "shift_lead");
await o.click('button:has-text("Add to team")');
await o.waitForLoadState("networkidle");
const t2 = await o.locator("main").innerText();
if (!t2.includes("Harman Test")) throw new Error("new shift manager not listed");
if (!/Shift manager/.test(t2)) throw new Error("shift manager group missing");
log("added a shift manager; listed under Shift manager with 'not yet' app state:", /not yet/.test(t2));

// Schedule positions
await o.goto(`${BASE}/schedule?location=${chosen}`);
await o.waitForSelector("aside nav");
const posOpts = await o.locator('select[name="position"] option').allTextContents();
log("shift positions:", posOpts.join(" | "));
if (!posOpts.includes("Shift manager")) throw new Error("no shift manager slot");
await o.screenshot({ path: "/tmp/admin-schedule.png", fullPage: true });

// Store manager: no Bank/Stores/Brand, no rate column
const m = await signIn("manager@example.com");
const mnav = await m.locator("aside nav").innerText();
log("manager nav:", mnav.replace(/\n+/g, " · "));
for (const not of ["Bank", "Brand", "Stores", "Marketing"]) if (mnav.includes(not)) throw new Error(`manager sees ${not}`);
await m.goto(`${BASE}/staff`);
await m.waitForSelector("aside nav");
const mteam = await m.locator("main").innerText();
if (/\/h\b/.test(mteam) || /Hourly rate/.test(mteam)) throw new Error("manager sees pay");
log("manager: no pay visible on Team");
await m.screenshot({ path: "/tmp/admin-manager-today.png", fullPage: true });

// Mobile shell
const mob = await browser.newContext({ viewport: { width: 390, height: 800 }, storageState: await o.context().storageState() });
const mp = await mob.newPage();
await mp.goto(`${BASE}/dashboard`);
await mp.waitForSelector('button[aria-label="Menu"]');
await mp.click('button[aria-label="Menu"]');
await mp.waitForSelector("aside nav");
await mp.screenshot({ path: "/tmp/admin-mobile.png" });
log("mobile drawer opens");

await browser.close();
log("ALL PASSED");
