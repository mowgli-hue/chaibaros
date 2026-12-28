# End-to-end checks

Playwright scripts run against a local build (`npm run build && PORT=3000 npm run start`, server log at `/tmp/next.log`
so the scripts can pick up magic links). Install Playwright once: `npm i -g playwright && npx playwright install chromium`.

- `admin.mjs` — owner and store-manager sign-in, role-scoped sidebar, store switcher cookie, Team page, schedule positions, mobile drawer
- `staff-app.mjs` — add a member, phone + PIN sign-in, clock in, availability, report a problem, manager resolves, sign out
- `staff-security.mjs` — "Data unavailable" for a store with no POS, random starter PIN shown once, PIN reset and deactivation revoke phone sessions

Run: `node e2e/admin.mjs`. Each script prints `ALL PASSED` or throws at the failing step.
