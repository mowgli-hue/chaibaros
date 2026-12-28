import { chromium, devices } from "playwright";
import fs from "node:fs";
const BASE = "http://localhost:3000"; const log = (...a) => console.log("•", ...a);
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
const p = await ctx.newPage();
await p.goto(`${BASE}/login`); await p.fill('input[name="email"]', "mowgli@junglelabsworld.com"); await p.click('button[type="submit"]'); await p.waitForTimeout(1500);
const links = [...fs.readFileSync("/tmp/next.log", "utf8").matchAll(/https?:\/\/localhost:3000\/api\/auth\/callback\/resend\?[^\s]+/g)].map((m) => m[0]);
await p.goto(links.at(-1)); await p.waitForSelector("aside nav");
const kg = await p.locator("aside select option", { hasText: "King George" }).getAttribute("value");
// Today: local KG has no Clover → Data unavailable
await p.goto(`${BASE}/dashboard?location=${kg}`); await p.waitForSelector("aside nav");
const today = await p.locator("main").innerText();
if (!today.includes("Data unavailable")) throw new Error("no 'Data unavailable' for unconnected store");
log("Today shows 'Data unavailable' for a store with no POS");
await p.screenshot({ path: "/tmp/today-unavail.png" });
// Add person with blank PIN → random PIN banner
const suffix = String(Math.floor(Math.random()*9000)+1000); const phone = "604555" + suffix; const NAME = "Pin Test " + suffix;
await p.goto(`${BASE}/staff?location=${kg}&add=1`);
await p.fill('input[name="name"]', NAME); await p.fill('input[name="phone"]', phone);
await p.click('button:has-text("Add to team")'); await p.waitForSelector("text=Their PIN is");
const banner = await p.locator("main").innerText();
const pin = banner.match(/Their PIN is\s*(\d{4})/)[1];
log("random PIN generated:", pin.length === 4 ? "4 digits" : pin);
// Staff signs in on a phone with that PIN
const ph = await browser.newContext({ ...devices["iPhone 13"] }); const s = await ph.newPage();
await s.goto(`${BASE}/app/login`); await s.fill('#identifier', phone); await s.fill('#pin', pin); await s.click('button:has-text("Sign in")');
await s.waitForSelector("text=Where are you working?", { timeout: 15000 }); log("staff signed in with the random PIN");
// Manager resets PIN → staff session revoked
const userRow = p.locator("tr", { hasText: NAME });
await userRow.locator('input[name="pin"]').fill("9999"); await userRow.locator('button:has-text("Reset")').click(); await p.waitForLoadState("networkidle");
await s.goto(`${BASE}/app/shifts`); await s.waitForTimeout(1500);
if (!s.url().includes("/app/login")) throw new Error("staff session survived a PIN reset: " + s.url());
log("PIN reset signed the phone out");
await s.fill('#identifier', phone); await s.fill('#pin', "9999"); await s.click('button:has-text("Sign in")'); await s.waitForSelector("text=Where are you working?"); log("new PIN works");
// Deactivate → signed out again
await p.goto(`${BASE}/staff?location=${kg}`); await p.locator("tr", { hasText: NAME }).locator('button:has-text("Deactivate")').click(); await p.waitForLoadState("networkidle");
await s.goto(`${BASE}/app/shifts`); await s.waitForTimeout(1500);
if (!s.url().includes("/app/login")) throw new Error("staff session survived deactivation");
log("deactivation signed the phone out");
await browser.close(); log("ALL PASSED");
