# Setup and UAT guide

This guide covers PR #5 (Pine Labs automatic payments) and PR #6 (public gaming website and reservations). Follow the relevant section after merging. Do not use production payment credentials until UAT passes.

## 1. Prepare a test server

1. Use a clean checkout of merged `main` and install Node.js 22 LTS.
2. From the repository root run:
   ```sh
   npm install
   npm test
   ```
3. Resolve test failures before connecting a merchant account.
4. Start the server with `npm run server`. Open the manager console at `http://localhost:3000` (or your configured HTTPS URL) and sign in with the administrator account created during initial installation.
5. Change default credentials before exposing the server beyond a trusted test network. Back up the database before payment/reservation tests.

## 2. PR #5 — Pine Labs UAT setup

### Obtain UAT credentials

In the Pine Labs Online UAT/sandbox dashboard, obtain the UAT Client ID, UAT Client Secret and the dedicated webhook signing secret. The webhook signing secret is separate from the OAuth Client Secret unless Pine Labs explicitly confirms otherwise. If webhook setup is not visible in your dashboard, contact Pine Labs support and ask them to register the webhook for your UAT merchant account.

### Configure the server

Set these variables on the server host or hosting provider's secret manager. Never put secrets in browser code, source control, or chat.

| Variable | Value |
| --- | --- |
| `PINELABS_CLIENT_ID` | UAT Client ID |
| `PINELABS_CLIENT_SECRET` | UAT Client Secret |
| `PINELABS_WEBHOOK_SECRET` | UAT webhook signing secret supplied by Pine Labs |
| `PINELABS_ENV` | `sandbox` |
| `CAFE_PUBLIC_URL` | Public HTTPS origin, e.g. `https://cafe.example.com` |

If Pine Labs supplied a merchant-specific API base URL, set `PINELABS_BASE_URL`; otherwise leave it unset. Restart the server after setting variables.

### Register the webhook

1. Register this endpoint with Pine Labs: `https://YOUR_PUBLIC_HOST/webhooks/pinelabs`.
2. Subscribe to `payment_link.processed`.
3. The server must be reachable from Pine Labs over public HTTPS. A localhost or LAN-only address cannot receive provider webhooks.
4. Ask Pine Labs to confirm the webhook is enabled for the UAT merchant account.

A browser redirect/return page is not proof of payment. The server must validate the signed webhook before crediting a wallet or marking a food order paid.

### Run the UAT tests

Use Pine Labs-supported UAT payment methods and small test amounts.

1. Start a wallet top-up from the customer checkout. Confirm the server creates a hosted payment link and the customer reaches Pine Labs checkout.
2. Complete a successful UAT payment.
3. Check Pine Labs webhook delivery history and server logs. Confirm `payment_link.processed` reaches the endpoint and signature verification succeeds.
4. Confirm the wallet is credited exactly once for the exact INR amount.
5. Place a food order and complete hosted checkout. Confirm a paid food invoice/order is created and appears in the staff queue.
6. Replay/retry the same webhook if the dashboard supports it. Confirm there is no second credit or duplicate paid order.
7. Test a failed/cancelled checkout. Confirm no credit and no paid order.
8. If possible in UAT, test an invalid signature and mismatched amount/reference. Confirm they are rejected and do not fulfil payment.

Record payment-link references, event IDs, outcomes and log timestamps. Do not record secrets or full payment credentials.

### Before production

Obtain production activation and production credentials separately; register the production webhook and signing secret; then set `PINELABS_ENV=production`. First perform a controlled low-value live transaction and reconcile it in the merchant dashboard. Confirm settlement, refunds and support procedures with Pine Labs. Automated signature tests do not prove merchant-specific checkout or webhook delivery.

## 3. PR #6 — website editor and reservations

### Publish venue content

1. Sign in to the manager console and open **Website & bookings**.
2. In the website/content pane, enter the verified venue name, tagline, address, phone, email, opening hours, prices, offers and events; save/publish.
3. Open `https://YOUR_PUBLIC_HOST/site` (or `http://localhost:3000/site` for local testing) in a private browser window.
4. Confirm the public page reflects saved content and exposes no manager controls.
5. Replace all placeholder copy and imagery. Verify every price, offer, event date and contact detail with the venue owner.

The content editor is administrator-only. Staff can manage reservations but should not need administrator access just to do that.

### Test public booking and manager lifecycle

1. Open `/site`, select a date, start time, duration and available station/host.
2. Submit a test booking with a test customer and a phone/email address you control.
3. Confirm the form reports success only after the server accepts it.
4. In **Website & bookings → Reservations**, confirm the booking appears with correct customer, station, date, time and source.
5. Submit an overlapping booking for the same station/time. It should be rejected.
6. Try a different free station or non-overlapping time. It should be accepted.
7. Check the live-PC safety rule: a PC with a live session is not bookable inside the configured two-hour window.
8. Cancel a test booking in the manager console. Confirm it is marked cancelled and retained in history.
9. Create an offline/walk-in reservation from the manager console. Confirm it appears in the same list and is labelled as offline.
10. Recheck public availability after creating and cancelling bookings.

Also test timezone/date boundaries relevant to the venue, two near-simultaneous requests for the same station/time, staff-versus-admin permissions, and exclusion of maintenance/reserved PCs. Test on the actual server, not only by inspecting page source.

### Before advertising the booking link

The public form currently confirms a reservation immediately. Before public launch, publish the venue's confirmation, cancellation, no-show, refund and privacy policies. Add customer verification and anti-spam protection appropriate to expected traffic. Do not imply email/SMS confirmation or payment has occurred unless separately implemented and tested.

## 4. Go-live checklist

- [ ] `npm test` passes on the merged commit.
- [ ] Database backup and restore procedure verified.
- [ ] Default credentials changed; staff/admin permissions reviewed.
- [ ] Venue details, prices, offers, events and policies verified.
- [ ] Public booking tested from a separate browser/device.
- [ ] Overlap, cancellation, offline booking and live-PC restriction tested.
- [ ] Pine Labs UAT checkout, signed webhook and duplicate-event handling verified (PR #5).
- [ ] Production credentials/webhook configured only after UAT approval.
- [ ] HTTPS, firewall, logs and backup schedule checked.

If a step fails, stop before public launch and capture the non-secret error and relevant server log excerpt for troubleshooting.
