# 💸 HisaabKitaab

Free, offline-first expense splitter (PWA) built for India: UPI settle, WhatsApp reminders, unlimited expenses, no paywall.

## Features
- Unlimited groups/expenses, no daily limit, no ads
- Splits: equal, exact, percent, shares, **by item** (tax/tip shared proportionally)
- **Receipt scan** (on-device OCR, free) → auto item list
- **UPI one-tap pay** (`upi://pay` deep link) + **WhatsApp reminder** (one-tap share)
- Debts view: direct (who owes whom) or **simplified** (fewer payments)
- Recurring expenses (weekly/monthly), charts, CSV export
- Hindi / English, dark mode, offline-first, installable
- Friends join by link – only a name is needed, no account/signup

## Run locally (no build step)
```
cd hisaabkitaab
python3 -m http.server 8000     # open http://localhost:8000
```
Works fully on one device with no setup.

## Enable free multi-device sync (optional, ₹0)
1. Create a free project at supabase.com.
2. SQL Editor → run `supabase/schema.sql`.
3. SQL Editor → run `supabase/permissions.sql` so only entry owners/admins can edit data.
4. SQL Editor → run `supabase/maintenance.sql` for daily expiry/compaction.
5. Put Project URL and anon key in `js/config.js`.
   (The anon key is meant to be public; the table is locked, access is only via the two RPCs and an unguessable 16-char group code.)

Note: Supabase free projects pause after ~1 week of inactivity; just resume from the dashboard.

Storage retention: admin deletion and last-member leave remove the cloud row immediately. Groups with no active members or no writes for 90 days are permanently deleted. Deleted expenses/payments are compacted after 30 days. Export CSV before permanent deletion.

## Deploy free
Upload the folder to Cloudflare Pages, Netlify, Vercel or GitHub Pages (all free). Open the URL on a phone → "Install app" / "Add to Home Screen". A PWA needs no Play Store fee.

## Limits (by design, to stay free)
- WhatsApp reminders open WhatsApp with a ready message (fully automatic sending needs a paid API).
- No bank/SMS auto-import, no live currency conversion (currency is per group).
- Anyone with a group's invite link can edit it. Share links only with trusted people.
- Receipt OCR needs internet the first time (engine is then cached).
