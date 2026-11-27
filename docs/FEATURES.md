# Studio Booking features

Self-hostable classes, memberships, and front-desk tools for independent studios. Start with the synthetic demo in the [deployment guide](DEPLOY.md).

## Daily work

- Publish classes, workshops, and appointments. Schedule rooms and instructors, limit capacity, keep attendance rosters, and check participants in.
- Offer drop-in checkout, one-time class packs, and recurring memberships. Use an active pass to book within its credit balance. Track cancellations, expired holds, pass standing, and signed renewal and failed-payment events.
- Allow guests to join a full class's waitlist, then fill an open seat and allocate membership credit. Use customer links and reminders for bookings and passes.
- Record front-desk sales through hosted checkout, including line items and tax adjustments. Review attendance and payment totals and export records.

## Shared features

- Private staff workspace, date and location controls, scoped access, responsive forms, and a printable view where an operational document is useful.
- Public request and customer pages use access scoped to the current record. Operator staff can share an expiring link. Use the Activity tab for updates and attachments, and Customer tools for payments or queued messages where applicable.
- CSV export for each record type, CSV preview and import, and repeatable imports using an optional `import_key`. Imports are limited to 100 rows per batch and save valid rows independently.
- Operational reporting summarizes the most recent 1,000 records visible to the current workspace. Full CSV export per record type supports up to 10,000 records. Payments are in USD with operator-entered fees and taxes.
- Google sign-in per installation with Supabase email fallback. A verified Resend sender and a Linq API line enable live notifications. Use [setup](DEPLOY.md) to see each provider's steps.

## How to verify

The browser test buys a test membership, joins a full class’s waitlist, frees the occupied spot, moves the member into it, checks them in, and verifies remaining credits. The database suite verifies row access and concurrent booking and reconciliation behavior. Automated tests use local Auth and database services with synthetic records, a simulated Stripe Checkout, and a local delivery queue.

## Workflow references

[Mindbody fitness](https://www.mindbodyonline.com/business/fitness) · [WellnessLiving plans](https://www.wellnessliving.com/pricing/) · [WellnessLiving membership settings](https://help.wellnessliving.com/en/articles/9558933-membership-settings)

The shared scope covers day-to-day first-party workflows. Vendor-operated marketplaces, live OTA and accounting sync, native mobile apps, payroll, and general-purpose website builders are separate products or integrations.
