# AWS Day organizer platform

AWS Day gives local AWS community organizers a public `city.awsday.org` event site and a private workspace. The global homepage uses the visual style of the Toronto, Victoria and Vancouver city sites and links visitors to those sites while their organizers migrate.

## Opportunity alerts

The homepage keeps the city request first. The [sponsor](https://awsday.org/#alerts/sponsor), [speaker](https://awsday.org/#alerts/speaker) and [volunteer](https://awsday.org/#alerts/volunteer) links preselect worldwide, region and city respectively. Each role can follow up to 20 places or the whole world. A city can be entered before the organizers request a site. Country and region filters need a recognized country in the city record. A city name without a country matches that name worldwide.

Subscribers confirm an email code and can [manage alerts](https://awsday.org/#alerts/manage) without a portal session. Preferences belong to the verified address and stay private. Subscribing never submits an application. An unsubscribe link opens a confirmation page and only the confirmation button changes the subscription.

The existing scheduled mail worker checks approved public pages every five minutes, continuing large batches on later runs. A new city is eligible for a week after approval for people already subscribed when it joined. Currently open calls, including scheduled openings, link to the matching application forms. Closed or hidden calls have no application link. The reminder uses the public start date, three calendar months before the event in its local time zone. An event first matched inside that window gets a catch-up notice with its actual date. Standalone sites outside the platform do not supply application windows.

Overlapping roles and triggers share an email. The worker rechecks subscription and public record versions when reserving delivery. Ambiguous SES timeouts retain the reservation. Confirmed throttling and server errors allow a later attempt. Deploy the web function and mail worker together using the existing global platform package. The worker uses the existing table, SES sender and timer. In local preview, the server prints codes to its console. Automated tests use a simulated mailbox.

## Organizer workflow

See the [speaker and attendee guide](SPEAKER-GUIDE.md) for form setup, evaluation plans, email, scheduling, attendee feedback and exports.

1. [Request a city address](https://awsday.org/organize/?request=1). Sign in with an email code and provide the user group link and leadership evidence. Both organizer sites direct new requests to this one registry. Pending and approved city addresses are protected.
2. A platform administrator [reviews the request](https://awsday.org/organize/?admin=1). Approval creates the city and a public coming-soon page together. The owner receives an email with the website address and a link to the editor. Reviewers can retry a failed welcome from the reviewed list. Toronto, Victoria and Vancouver retain their existing Canadian sites until first publication.
3. Set up the event using the web editor. Add the date, time zone, venue and map, Luma or Meetup RSVP link, schedule, speaker profiles, sponsors and photo carousel. Upload images from the device or provide public HTTPS links. The browser resizes uploads before saving. Publish to list the city in the directory.
4. Review volunteer signups, sponsorship interest and session proposals. Publish role-specific instructions and announcements for approved participants. Optionally email the approved members of that role and share a volunteer group-chat link.
5. Use the role tabs to invite speakers, review sponsor profiles and assign volunteers. Open **Committee** for the shared plan.

### After applications arrive

Each application has a private conversation with the relevant committee. Applicants can ask questions before a decision. Committee replies and participant updates trigger an email with private portal links. Each signed-in participant receives at most one automatic update email per event per calendar day in the event time zone. A person with several roles receives one combined notification. Private messages, contracts and billing details stay in the portal.

The dispatcher groups changes for at least ten minutes. Later changes after a daily notification carry over to the next local day. It checks current membership and event year before sending. An unsuccessful email attempt reserves that day's slot to prevent accidental duplicate delivery and leaves the update queued for the next day. Pending markers expire after seven days. Explicit correspondence, decision letters and full announcements are separate from automatic notifications. Sign-in codes and invitations are immediate.

**Speaker proposals** supports individual ratings and personal notes, a shared score and decision, an abstract-focused view, ranked search and a CSV download. Authors can identify themselves in abstracts. Another committee member must review a committee member’s own proposal. Reserve a room and time before or after acceptance. The server checks the event dates, overlapping rooms and speaker availability, including concurrent bookings. For manually entered agenda items use the room as the track for conflict checks.

Invited speakers confirm attendance and consent to publish a name, title, biography and optional photo. They can share private slide and demo links and presentation requirements. Confirmed profiles appear in the speakers section. Timed talks appear in the agenda. A withdrawal releases the slot and removes the listing. Confirmed talks, public profiles and listed sponsors are maintained separately from the manual website entries. All respect the event and section visibility rules.

**Sponsors** can supply company and billing information and upload a logo. A public listing requires sponsor consent and committee approval. A public profile change requires approval again. Record the tier, currency, amount, due date and whether payment was received. Payment is handled outside AWS Day.

**Volunteers** can see their committee lead, duty, shift, meeting point and instructions. Include the group chat invitation in volunteer portal settings. The agreement explicitly describes the role as unpaid.

**Agreements** are specific to one event and application. Enter the terms, save a private draft, review the exact text, then sign and send it to the participant portal. A different person must countersign. Each signature records the verified email, typed name, explicit consent, UTC time and a SHA-256 digest of the document. Both parties can download the text and signing record. Withdraw an unsigned copy to replace it. Later changes preserve signed copies. Ask participants to download their copies before archiving the event.

**Committee** includes tasks with assignees and deadlines, meetings with agenda and notes, calendar downloads and a staff run of show. The committee can read the plan and members can update their assigned task status. Operations managers maintain the plan. Volunteer managers also see the assigned volunteer shifts on the run of show.

### Visibility and annual events

Each content section can be hidden, shown, or scheduled. The server evaluates opening and closing times on each page load and form submission in the selected event time zone. The opening minute is included and the closing minute excluded. The editor rejects missing daylight-saving minutes and uses the first occurrence of any repeated minute. Hidden content stays in the editor. Unpublishing a current event closes applications and restores a placeholder for new city sites.

Under **Event years**, the owner or Master Admin can archive the current year and start a later one. Confirm the year before continuing. Published editions freeze only the currently visible content at `/past-events/YYYY/` and disable applications and RSVP. The footer lists published editions. Draft archives remain private. Participant records and communications are kept in the old edition. The owner and Master Admin can view those records read-only. Committee responsibilities carry forward. A GitHub connection does not.

The first edition retains the original storage keys. Subsequent editions have separate partitions. No bulk data migration is required.

## Access and transfers

A verified Master Admin can see the city request queue and every approved workspace. Reviewers can decide requests. Their city access comes from their own memberships.

Each city has one City Owner. Only the owner or Master Admin can manage the team and transfer ownership. In **Organizer team**, assign any combination of six responsibilities or choose a single restricted role.

| Responsibility | Access |
| --- | --- |
| Event website | Edit, publish, upload photos and manage the agenda, speaker profiles and sponsor logos |
| Speakers | Manage the call, review proposals, schedule accepted talks and communicate with speakers |
| Sponsors | Review profiles, manage listings, issue contracts, track payments and contact sponsors |
| Volunteers | Review signups, assign shifts, issue agreements and contact volunteers |
| Communications | Send updates to any approved group without viewing individual applications |
| Committee operations | Assign duties and manage tasks, meetings and the event-day plan |

The restricted roles are **Evaluator** for assigned ballots, **Read-only committee** for the committee plan and **Developer** for public feeds and embed instructions. Each excludes other responsibilities and access to participant management.

Speakers access alone allows a member to schedule accepted talks. The website editor controls when the entire agenda is visible. Explicit permission lists carry forward unchanged. Unrestricted co-organizers have all six responsibilities. To transfer ownership, choose an existing co-organizer and confirm. The former owner becomes an unrestricted co-organizer. Application history stays with the original applicant.

A speaker, volunteer or sponsor can see their own submissions. Approval unlocks instructions and announcements for that role in that city. Public event pages require no login.

### Optional GitHub updates

The web editor works without GitHub. After publishing an event, the owner or Master Admin can open **Organizer team → Advanced · GitHub publishing**. Choose a repository and branch, download the workflow and example event JSON, and follow the instructions in the panel. The organizer app verifies the GitHub Actions identity and invokes the web service directly. Updates can change only supported public content fields. The workflow cannot change publication status, visibility windows, committee access, participant records or private instructions. Transferring ownership or starting a new year revokes the connection. The legacy S3 publishing path has its own separate activation setting.

## Local development

Run these commands in this directory with Node.js 22 or later.

```sh
npm test
npm run dev
```

Open `http://127.0.0.1:3000/`. The preview uses an in-memory store and prints the email sign-in codes to its console. Its default platform administrator is `organizer@example.com`. Set `PLATFORM_ADMIN_EMAILS` to override reviewer addresses and `PLATFORM_MASTER_ADMIN_EMAIL` to test the single Master Admin account. An example published city is available under `/city/<slug>` after you request, approve and publish an event locally.

For browser workflows, set `AWS_DAY_PLAYWRIGHT_MODULE` to an installed Playwright package entry point. Set `AWS_DAY_CHROME` to an existing Chrome executable if you are using a system browser. Set `AWS_DAY_JSQR_MODULE` to the jsQR module entry point for independent QR decoding. The automated tests use a captured mailbox, simulated identity providers and synthetic email addresses.

## Production

Follow the [AWS deployment instructions](infra/README.md) to stage the application and verify domain and SES readiness before switching traffic. The canonical site is `https://awsday.org`, with published cities under `https://<city>.awsday.org`.

The apex and `www` hosts on `awsday.ca`, `awsdays.com` and `awsday.net` redirect to the canonical hostname. Existing city subdomains on `awsday.ca` have independent DNS records and retain their event pages and archives. Email DNS records remain in place for `info@awsday.ca`.
