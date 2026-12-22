# Studio Booking features

Self-hostable classes, memberships, and front-desk tools for independent studios. Start with the synthetic demo in the [deployment guide](DEPLOY.md).

## Contents

- [Feature overview](#feature-overview)
- [Daily work](#daily-work)
- [Repeat a weekly class or appointment](#repeat-a-weekly-class-or-appointment)
- [Workflow screenshots](#workflow-screenshots)
- [Shared features](#shared-features)
- [How to verify](#how-to-verify)
- [Workflow references](#workflow-references)
- [Rolling schedule rules](#rolling-schedule-rules)
- [Members, waivers and cancellations](#members-waivers-and-cancellations)
- [Website booking widget](#website-booking-widget)
- [Import studio CSV files](#import-studio-csv-files)
- [Automatic waitlist and instructor access](#automatic-waitlist-and-instructor-access)
- [Timetable, front desk and members](#timetable-front-desk-and-members)
- [Updated workflow screenshots](#updated-workflow-screenshots)
- [Supported features](#supported-features)

## Feature overview

- **Publish a timetable**. Offer classes, workshops and appointments with room and instructor availability and recurring schedules.
- **Run the front desk**. Manage reservations, waitlists, passes, waivers, attendance and customer notices.
- **Sell and retain memberships**. Take drop-in payments, sell packs and recurring memberships, and review member retention and activity.

## Daily work

- Publish classes, workshops, and appointments. Schedule rooms and instructors, limit capacity, keep attendance rosters, and check participants in.
- Offer drop-in checkout, one-time class packs, and recurring memberships. Use an active pass to book within its credit balance. Track cancellations, expired holds, pass standing, and signed renewal and failed-payment events.
- When staff reserve a visit using a pass, select the member first and choose one of that member's active passes. The reservation records the matching credit use.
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

Published plans show their price, billing cadence and class credits or unlimited access. After checkout, the member can use the pass to book from their portal.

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
- Public request and customer pages use access scoped to the current record and contact. Operator staff can share expiring links and reissue them after contact changes. Use the Activity tab for updates and authorized attachments, and Customer tools for payments or queued messages where applicable.
- CSV export for each record type, CSV preview and import, and repeatable imports using an optional `import_key`. Imports are limited to 100 rows per batch and save valid rows independently.
- Operational reporting summarizes the most recent 1,000 records visible to the current workspace. Full CSV export per record type supports up to 10,000 records. Payments are in USD with operator-entered fees and taxes.
- Google sign-in per installation with Supabase email fallback. A verified Resend sender enables live email. Twilio supports consent-based SMS, delivery updates, replies on existing records, and STOP and START handling with Advanced Opt-Out. The same business number can forward incoming calls to a configured phone. Use [setup](DEPLOY.md) to see each provider's steps.

## How to verify

Run `npm run check` for lint, types, unit tests and a production build. With a fresh local Supabase database and demo seed, run `npm run test:db` and `npm run test:e2e`. See [deployment and local setup](DEPLOY.md) for the required environment. The suites use fictional records and simulated providers.

The browser suite verifies a class waitlist and member credits, weekly schedule conflicts, recurring cash terms, a file-only CSV import with pricing and an instructor’s own roster. The database suite checks renewal receipts and credit cycles.

## Workflow references

See the [comparison with other tools](COMPARISON.md) for examples of where the workflows overlap.

## Rolling schedule rules

Open **Schedule rules** and choose an existing class. Set the publication horizon and optional blackout dates, then set the rule to **Active**. Scheduled processing publishes future copies in the location’s time zone. The same occurrence is only created once. Staff can pause the rule to stop generation.

## Members, waivers and cancellations

Invite a member account linked to the studio contact. After sign-in, the member sees upcoming visits, visit history, memberships and remaining pack credits. Selecting a record opens its private customer controls.

In **Waivers**, publish the terms and select the waiver on a class. The booking page preserves the terms version. A guest can sign for the current visit. A member who signs while signed in to their linked member account can reuse that signature for later verified visits using the same revision. A new revision requires a fresh signature for new bookings. Staff can review the signed date and signer in **Waiver history**.

Guest bookings use a separate contact unless the guest is signed in to their linked account or is redeeming a linked pass. Invite the correct contact when offering a member account. Attendance for a class with a required waiver needs applicable signature evidence.

Set **Early cancellation hours** and optionally **Keep the credit on a late cancel** on a class. The policy is recorded with the enrollment. On-time cancellations release the seat and any reserved credit. A configured late cancellation releases the seat and retains the credit used for the booking.

## Website booking widget

Edit a location and list the HTTPS website origins allowed to frame its booking widget. Copy the embed snippet from that record. The widget shows published options from the location and links to the app to finish booking. Capacity and price are checked again during booking.

## Import studio CSV files

Open **Import studio records**, choose Mindbody, Momence or Walla, and upload an exported CSV. Choose **Pricing options only** for a catalog without member emails, or load contacts and remaining credits separately. Preview each file before committing. Pricing imports create unpublished plans that staff can review before selling; they do not start a subscription. Preview the name and email matches and any class credits. Supported pack rows use a whole remaining credit count and optional ISO expiry date. Imports use files supplied by the operator. For refunds, original charges and waiver documents, keep the underlying source records available for reconciliation.

## Automatic waitlist and instructor access

Set **Automatically offer open seats** on a class. Scheduled processing checks the original queue order and promotes the next eligible member. Valid passes hold the seat and paid bookings receive a payment window.

Use **Team access** to invite an instructor, then link the account to an instructor record. The instructor can open assigned sessions, see the roster and check in attendees. Changing a future class’s time, instructor, or room, or canceling it, updates that occurrence and queues one email for each affected registration with an email address. A booked class can move to an available time at its current studio. Resolve the roster before moving it to another studio, and keep the original schedule for recorded attendance. The editor previews the affected roster before save. **Activity** shows the notice count so staff can follow up with the rest of the roster.

## Timetable, front desk and members

The public class form filters by location, instructor, style, level, date and time. Full classes show their waitlist option. Staff can publish a recurring class rule and use the same availability for manual weekly copies. Review the roster when changing one session.

From a member record, open **Member history** to see upcoming and prior visits, waiver completion and remaining pass credits. Owners and managers can also view payments. An assigned instructor can check attendance from their class roster.

On a pending recurring pass, a manager can record a cash, check or bank receipt and enter the period it covers. Renew a cash-funded pass from **Customer tools**. Each renewal has its own term and receipt. Class credit redemption checks the term dates.

Use **Import studio records** to preview a file exported from Mindbody, Momence or Walla. Review the pricing, member and pass rows, credit balances and source provenance. Imported waiver flags remain reference information. A signature taken in the app keeps its own evidence.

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

### Waiver coverage across visits

![The repeat-class roster recognizes a current waiver signed on a prior visit.](screenshots/repeat-waiver-roster.png)

![The member’s history shows the signer and signature date alongside visit and account details.](screenshots/member-waiver-history.png)

### Class changes and notices

![The class activity log confirms a notice was queued after an instructor change.](screenshots/class-roster-notice.png)

### Review a pricing-only export

![An operator previews a Walla pricing CSV before importing it.](screenshots/studio-pricing-import.png)

For Mindbody, export the detailed Visits Remaining report when you need member emails and remaining visit counts. Save spreadsheet exports as CSV. Walla documents separate contact and plan reports. For Momence, use the fields from the selected customer or membership report. Pricing files need a plan name and USD price. For a file variant with other headers, match the columns to Member Email, Plan Name, Remaining Credits, or Plan Price as appropriate. [Mindbody report](https://support.mindbodyonline.com/s/article/203256803-Visits-Remaining-report?language=en_US) · [Walla exports](https://support.hellowalla.com/walla-export-capabilities-reports-and-other-downloadable-data-by-product-area-walla-support-center) · [Momence reports](https://help.momence.com/en/articles/12030052-reports-analytics-faqs)

### Open a new studio for bookings

After the first owner signs in, open **Studio setup**. Review the location, publish an upcoming session, and verify the first booking in the roster. The checklist uses records in your workspace. Use the public timetable link to view the guest experience, and use the local demo to exercise a test booking.

![The owner’s setup checklist links to the studio, class settings, and enrollments.](screenshots/studio-setup.png)

### Review attendance progress

Members can open **Attendance progress** on their Overview. Checked-in and completed visits contribute to the last 12 studio weeks. The current streak stays active until the current week ends. Expand **Visits by week** to see the underlying counts.

![A member sees two visits and a two-week attendance streak.](screenshots/attendance-progress.png)

### Review workshop history

Choose **Workshop** under **Session type** in Reports to see historical workshop attendance, capacity, return visits, and receipts tied to the selected sessions. Download the CSV for the same selection. General pass and sale receipts appear in the unfiltered report.

![The historical report shows attendance and available seats for workshops.](screenshots/workshop-history.png)

## Supported features

- **Timetable and reservations**. Classes, workshops and appointments, room and instructor scheduling, public filters, website booking widgets, capacity and checkout holds, weekly copies and recurring rules with blackout dates, class change notices with roster preview.
- **Waitlists and check-in**. Manual and automatic waitlist promotion, payment windows, valid-pass seat claims, staff and assigned instructor rosters, attendance and check-in, cancellations and credit restoration or retention based on policy.
- **Member records and waivers**. Linked member accounts, upcoming and past visits, plan and credit history, versioned waivers and repeat-visit coverage, signature evidence and a 12-week attendance view with streaks.
- **Billing and front-desk sales**. Drop-ins, class packs, pass credits, recurring card memberships, signed renewal and payment-failure events, Stripe Customer Portal, offline membership terms and renewals, itemized point-of-sale checkout with taxes.
- **Setup and reporting**. Owner launch checklist, CSV preview for Mindbody, Momence and Walla catalog, member and pass data, source provenance, attendance and seat usage, repeat visits and date-based retention, workshop history, receipts and filtered CSV.
- **Access and communication**. Private staff workspace and scoped locations and roles, invite-based Supabase email or optional Google sign-in, responsive pages, expiring customer links, activity logs, private attachments, record-level access, Resend email, consent-based two-way Twilio SMS with delivery status and STOP/START, optional forwarding to a business phone, mapped CSV previews and exports, and local provider simulation.
