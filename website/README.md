# Gaming lounge website

A responsive public-facing gaming lounge website with an editorial arena aesthetic, custom CSS-built hero artwork and restrained liquid-glass UI surfaces.

## Before publishing — required

1. Open `index.html` and edit the `VENUE` object near the bottom.
2. Replace the venue name, address, phone, opening hours, booking email and pass prices with verified details.
3. Replace the event placeholders with confirmed event names, dates, times and entry details. Remove any event or service the venue does not offer.
4. Replace the abstract gallery placeholders with real photos of the venue and equipment.
5. Review the privacy, terms and cancellations/refunds starter pages. They are templates, not legal advice or confirmed venue policies.
6. Deploy the contents of this folder to a public HTTPS static host only after all sample values and policy placeholders have been reviewed.

## Files

- `index.html` — gaming lounge landing page; edit the `VENUE` object for business details and prices.
- `privacy.html` — privacy policy starter.
- `terms.html` — terms starter.
- `refunds.html` — cancellation/refund starter.

The booking form does not pretend to submit a request. Configure `VENUE.bookingEmail` to enable a mailto handoff; until then, it tells visitors that no request was sent.

No payment credentials, customer data or payment processing code belongs in this static website. Payment processing remains in the Cafe Manager server.

## Pine Labs note

Pine Labs' Payment Links documentation says payment links can be used without a website. Its online payment gateway product page separately lists website/mobile-app and GST eligibility conditions for that gateway product. Confirm with Pine Labs which product is enabled on your merchant account before relying on this site as an onboarding requirement:
- https://www.pinelabs.com/docs/online-payments/payment-links
- https://www.pinelabs.com/online-payment-gateway
