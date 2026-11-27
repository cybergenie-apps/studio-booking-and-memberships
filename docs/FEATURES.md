# Studio Booking features

Self-hostable classes, memberships, and front-desk tools for independent studios. Start with the synthetic demo in the [deployment guide](DEPLOY.md).

## Daily work

- Publish classes, workshops, and appointments. Schedule rooms and instructors, limit capacity, keep attendance rosters, and check participants in.
- Offer drop-in checkout, one-time class packs, and recurring memberships. Use an active pass to book within its credit balance. Track cancellations, expired holds, pass standing, and signed renewal and failed-payment events.
- Allow guests to join a full class's waitlist, then fill an open seat and allocate membership credit. Use customer links and reminders for bookings and passes.
- Record front-desk sales through hosted checkout, including line items and tax adjustments. Review attendance and payment totals and export records.

## Repeat a weekly class or appointment

Open a future, open record in **Classes and appointments**, then choose **Repeat weekly**. Preview 1 to 12 weekly copies beginning the week after the source session, then choose **Create weekly copies**. Copies keep the source time in the studio’s time zone, along with its room, instructor, price, capacity, and public visibility. Enrollments stay with their original session.

Results show which sessions were created, which were already scheduled from that source, and any room or instructor conflicts. A time skipped by a daylight-saving change is flagged in the preview. After resolving a conflict, run the same series again to fill the missing date. Each created session can be edited separately.

## Workflow screenshots

These screenshots show the app in the seeded demo with fictional records.

### Studio overview

Front-desk staff can see upcoming classes, waitlists, and member activity.

![Studio dashboard with classes on sale, waitlist counts, active passes, and check-ins](screenshots/desktop-workspace.png)

### Book a class or appointment

Clients choose a class or appointment and can opt into the waitlist.

![Mobile studio booking form with class times, prices, and a waitlist option](screenshots/mobile-request.png)

### Activate a membership

After checkout, the member can use the pass to book from their portal.

![Active studio membership in the customer portal with a link to book using the pass](screenshots/active-membership.png)

### Join the waitlist

If the class is full, the member can join the waitlist and see their status.

![Customer portal confirming a waitlist spot for a full studio class](screenshots/class-waitlist.png)

### Track remaining class credits

When staff check a member in, the membership record reflects the credit used.

![Staff membership record showing one credit used and four remaining](screenshots/membership-credits.png)

### Build the next weeks of a class

Studio staff can see which dates were created and which ones need a schedule change.

![Weekly session results showing a published copy and a room scheduling conflict](screenshots/weekly-session-series.png)

## Shared features

- Private staff workspace, date and location controls, scoped access, responsive forms, and a printable view where an operational document is useful.
- Public request and customer pages use access scoped to the current record. Operator staff can share an expiring link. Use the Activity tab for updates and attachments, and Customer tools for payments or queued messages where applicable.
- CSV export for each record type, CSV preview and import, and repeatable imports using an optional `import_key`. Imports are limited to 100 rows per batch and save valid rows independently.
- Operational reporting summarizes the most recent 1,000 records visible to the current workspace. Full CSV export per record type supports up to 10,000 records. Payments are in USD with operator-entered fees and taxes.
- Google sign-in per installation with Supabase email fallback. A verified Resend sender and a Linq API line enable live notifications. Use [setup](DEPLOY.md) to see each provider's steps.

## How to verify

The browser test buys a test membership, joins a full class’s waitlist, frees the occupied spot, moves the member into it, checks them in, and verifies remaining credits. The database suite verifies row access and concurrent booking and reconciliation behavior. Automated tests use local Auth and database services with synthetic records, a simulated Stripe Checkout, and a local delivery queue.

The browser test creates a weekly copy, skips a room conflict, and verifies that retrying creates no duplicates. Unit tests cover daylight-saving time.

## Workflow references

[Mindbody fitness](https://www.mindbodyonline.com/business/fitness) · [WellnessLiving plans](https://www.wellnessliving.com/pricing/) · [WellnessLiving membership settings](https://help.wellnessliving.com/en/articles/9558933-membership-settings) · [WellnessLiving class scheduling](https://help.wellnessliving.com/en/articles/10517864-schedule-a-class) · [Openfront Gym scheduling](https://docs.openship.org/docs/openfront/gym)

The shared scope covers day-to-day first-party workflows. Vendor-operated marketplaces, live OTA and accounting sync, native mobile apps, payroll, and general-purpose website builders are separate products or integrations.
