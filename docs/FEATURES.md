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

Run `npm run check` for lint, types, unit tests and a production build. With a fresh local Supabase database and demo seed, run `npm run test:db` and `npm run test:e2e`. See [deployment and local setup](DEPLOY.md) for the required environment. The suites use fictional records and simulated providers.

The browser suite verifies a class waitlist and member credits, weekly schedule conflicts, recurring cash terms, a file-only CSV import with pricing and an instructor’s own roster. The database suite checks renewal receipts and credit cycles.

## Workflow references

[Mindbody fitness](https://www.mindbodyonline.com/business/fitness) · [WellnessLiving plans](https://www.wellnessliving.com/pricing/) · [WellnessLiving membership settings](https://help.wellnessliving.com/en/articles/9558933-membership-settings) · [WellnessLiving class scheduling](https://help.wellnessliving.com/en/articles/10517864-schedule-a-class) · [Openfront Gym scheduling](https://docs.openship.org/docs/openfront/gym)

The shared scope covers day-to-day first-party workflows. Vendor-operated marketplaces, live OTA and accounting sync, native mobile apps, payroll, and general-purpose website builders are separate products or integrations.

## Rolling schedule rules

Open **Schedule rules** and choose an existing class. Set the publication horizon and optional blackout dates, then set the rule to **Active**. Scheduled processing publishes future copies in the location’s time zone. The same occurrence is only created once. Staff can pause the rule to stop generation.

## Members, waivers and cancellations

Invite a member account linked to the studio contact. After sign-in, the member sees upcoming visits, visit history, memberships and remaining pack credits. Selecting a record opens its private customer controls.

In **Waivers**, publish the terms and select the waiver on a class. The booking page preserves the terms version. A member can sign from the booking link, and the same revision covers later visits. Staff can check in a member after the required waiver is signed.

Set **Early cancellation hours** and optionally **Keep the credit on a late cancel** on a class. The policy is recorded with the enrollment. On-time cancellations release the seat and any reserved credit. A configured late cancellation releases the seat and retains the credit used for the booking.

## Website booking widget

Edit a location and list the HTTPS website origins allowed to frame its booking widget. Copy the embed snippet from that record. The widget shows published options from the location and links to the app to finish booking. Capacity and price are checked again during booking.

## Import studio CSV files

Open **Import studio records**, choose Mindbody, Momence or Walla, and upload an exported CSV. Preview the name and email matches and any class credits. Supported pack rows use a whole remaining credit count and optional ISO expiry date. Imports use files supplied by the operator. For refunds, original charges and waiver documents, keep the underlying source records available for reconciliation.

## Automatic waitlist and instructor access

Set **Automatically offer open seats** on a class. Scheduled processing checks the original queue order and promotes the next eligible member. Valid passes hold the seat and paid bookings receive a payment window.

Use **Team access** to invite an instructor, then link the account to an instructor record. The instructor can open assigned sessions, see the roster and check in attendees. Moving or canceling an occurrence updates the relevant enrollments and queues a message to the affected roster.

## Timetable, front desk and members

The public class form filters by location, instructor, style, level, date and time. Full classes show their waitlist option. Staff can publish a recurring class rule and use the same availability for manual weekly copies. Review the roster when changing one session.

From a member record, open **Member history** to see upcoming and prior visits, waiver completion and remaining pass credits. Owners and managers can also view payments. An assigned instructor can check attendance from their class roster.

On a pending recurring pass, a manager can record a cash, check or bank receipt and enter the period it covers. Renew a cash-funded pass from **Customer tools**. Each renewal has its own term and receipt. Class credit redemption checks the term dates.

Use **Import studio records** to preview a file exported from Mindbody, Momence or Walla. Review the member and pass rows, credit balances and source provenance. Imported waiver flags remain reference information. A signature taken in the app keeps its own evidence.

Use **Reports** to see booked seats, attendance, returning members, class receipts and other payments. Filter by date, location, instructor or class style and download the detail as CSV. The retention rate compares the selected date range with the immediately preceding range of the same length.

## Updated workflow screenshots

### Studio schedule rule

![A class rule has a source session and publication horizon.](screenshots/studio-schedule-rule.png)

### Instructor roster

![An instructor sees names and attendance status for their assigned class.](screenshots/instructor-roster.png)

### Cash membership term

![The front desk enters the dates and tender for a manual membership term.](screenshots/studio-cash-term.png)

### Operations report

![The workspace shows dated metrics and the records included in the CSV export.](screenshots/operations-report.png)
