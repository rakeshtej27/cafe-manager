# Public cafe website

This is a lightweight, responsive static website intended to give the cafe a public web presence for customer information and merchant onboarding review.

## Before publishing — required

1. Open `index.html` and edit the `CAFE` object near the bottom.
2. Replace the cafe name, real address, phone, business email, opening hours, story and map URL.
3. Update the menu/experience copy to match the actual business. Remove any service you do not provide.
4. Replace all bracketed fields and review the privacy, terms and cancellations/refunds pages. They are starter templates, not legal advice or verified business policies.
5. Add real menu/pricing and GST/business details if applicable and accurate. Do not invent certifications, GSTIN, claims, prices or contact information.
6. Deploy the contents of this folder to a public HTTPS static host (for example, GitHub Pages, Netlify or Vercel) and use the resulting URL in Pine Labs only if your merchant application requires a website.

## Files

- `index.html` — cafe landing page; edit the `CAFE` object for business details.
- `privacy.html` — privacy policy starter.
- `terms.html` — terms starter.
- `refunds.html` — cancellation/refund policy starter.

No payment credentials, customer data or payment processing code belongs in this static website. Payment processing remains in the Cafe Manager server.

## Pine Labs note

Pine Labs' own Payment Links documentation says payment links can be used without a website. Its payment-gateway page separately states website/mobile-app and GST eligibility conditions for that gateway product. Confirm with Pine Labs which product is enabled on your merchant account before relying on this site as an onboarding requirement:
- https://www.pinelabs.com/docs/online-payments/payment-links
- https://www.pinelabs.com/online-payment-gateway
