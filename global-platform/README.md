# AWS Day organizer platform

AWS Day gives local AWS community organizers a public `city.awsday.org` event site and a private workspace. The global homepage uses the visual style of the Toronto, Victoria and Vancouver city sites and links visitors to those sites while their organizers migrate.

## General applications and invitations

The homepage keeps the organizer request first. Its [sponsor](https://awsday.org/#apply/sponsor), [speaker](https://awsday.org/#apply/speaker) and [volunteer](https://awsday.org/#apply/volunteer) links open separate applications. Each role can cover the whole world or up to 20 regions, countries and cities. A city can be entered before its site exists. Regional and country filters rely on a recognized country in the city record. An unqualified city name matches that name worldwide.

Guests verify each application with a single-use email link that expires in 30 minutes. Confirmation creates only that role and cannot sign someone in or overwrite an existing application. A signed-in applicant can [manage their applications](https://awsday.org/organize/?profile=1) independently. The dashboard groups current event submissions and invitations by role, using a separate chat and files for each submission. A sponsor may upload a private logo while awaiting review. Publishing still requires consent and approval.

On a current published event, reviewers can browse matching general applications for roles they manage, then invite a person by email. The applicant decides whether to share their account address and submit the saved answers. Acceptance creates a normal submitted application for that event in the same transaction that consumes the invitation. It works even when the public call is closed. It leaves event-specific answers and agreements for follow-up. Withdrawing a general application removes it from discovery and invalidates its pending invitations. Existing event submissions are independent.

## Opportunity emails

Applicants choose opportunity emails per role. A confirmed unsubscribe link disables all opportunity emails on that account without withdrawing applications or disabling invitations. The worker combines overlapping matches and checks for new cities, public event dates or date changes, open calls and upcoming events.

The existing scheduled mail worker checks approved public pages every five minutes, continuing large batches on later runs. A new city is eligible for a week after approval for people already subscribed when it joined. Currently open calls, including scheduled openings, link to the matching application forms. Closed or hidden calls have no application link. The reminder uses the public start date, three calendar months before the event in its local time zone. An event first matched inside that window gets a catch-up notice with its actual date. Standalone sites outside the platform do not supply application windows.

Overlapping roles and triggers share an email. The worker rechecks subscription and public record versions when reserving delivery. Ambiguous SES timeouts retain the reservation. Confirmed throttling and server errors allow a later attempt. Deploy the web function and mail worker together using the existing global platform package. The worker uses the existing table, SES sender and timer. In local preview, the server prints codes to its console. Automated tests use a simulated mailbox.

## Organizer workflow

See the [speaker and attendee guide](SPEAKER-GUIDE.md) for form setup, evaluation plans, email, scheduling, attendee feedback and exports.

1. [Request a city address](https://awsday.org/organize/?request=1). Sign in with an email code and provide the user group link and leadership evidence. Both organizer sites direct new requests to this one registry. Pending and approved city addresses are protected.
2. A platform administrator [reviews the request](https://awsday.org/organize/?admin=1). Approval creates the city and a public coming-soon page together. The owner receives an email with the website address and a link to the editor. Reviewers can retry a failed welcome from the reviewed list. Toronto, Victoria and Vancouver retain their existing Canadian sites until first publication.
3. Open **Public Facing → Event website** to set up the event. Add the date, time zone, venue and map, Luma or Meetup RSVP link, schedule, speaker profiles, sponsors and photo carousel. Upload images from the device or provide public HTTPS links. The browser resizes uploads before saving. Publish to list the city in the directory.
4. Review volunteer signups, sponsorship interest and session proposals. Publish role-specific instructions and announcements for approved participants. Optionally email the approved members of that role and share a volunteer group-chat link.
5. Open **Operations** to manage volunteers and sponsors, or choose **Committee** in that group for the shared plan. Open **Speakers** to review proposals and use speaker tools.

### Sign-in and workspace limits

The [organizer portal](https://awsday.org/organize/) opens your only event workspace automatically. If you manage several, choose a city at sign-in and use **Switch workspace** to change cities. A link to a specific event or application still opens that destination. The Master Admin retains the all-cities view.

Open **Profiles** for **Your Community Days**, **My talks and profile** or **Request a city site**. Password settings and connected accounts are under **Your Community Days**. The public speaker directory remains available from the AWS Day homepage.

An account can manage up to three cities as an owner or organizer team member. Event years in one city share a workspace. Participant roles, pending requests and platform-wide administrative access do not count. Existing assignments are preserved. Transferring ownership leaves the former owner on the team, so a city owner must also remove that team membership to free a place.

### After applications arrive

Use **Communications → Compose** for new messages. **Email only** sends to addresses and approved groups through the shared mailbox. **Portal announcement only** posts to one approved group under **Organizer updates**. **Email and portal announcement** also emails that group immediately. Attachments, signatures, drafts and scheduling apply to email-only messages. Replies stay in their original conversation.

Open **Communications → Announcements** for previous posts, delivery status and the option to resume an interrupted send. Keep the tab open while batches are sending. Group leads without shared mailbox access see this history for their own groups and can choose **New announcement**. Archived communications are read only.

Speakers, sponsors and volunteers have **Private chat** on each application, including before a decision. Only the applicant and the committee members managing that group can read it. A participant role grants no mailbox access. A person who also holds a committee role can still use the shared inbox if that role includes Communications.

After midnight in the event’s time zone, the next scheduled run sends one summary per person and event if the committee sent them new chat messages. It combines roles and proposals, with counts, latest message times and links to the relevant portals. The links open the most recent private chat for each role. Chat text stays private. Messages you sent yourself, external group chats, ordinary portal edits and announcements do not trigger a summary. Use the explicit email options for decisions or announcements that need separate delivery.

The worker verifies current access and event year before delivery. It reserves one send per event and local day, including shared inbox alerts for committee members. Failed attempts can retry the next day. Pending markers expire after seven days. Legacy generic update markers expire or are removed without sending because they do not identify chat activity. Requests for sign-in codes, invitations and direct organizer emails remain separate. Check failed direct deliveries in the portal and resend where needed.

**Speaker proposals** supports individual ratings and personal notes, a shared score and decision, an abstract-focused view, ranked search and a CSV download. Authors can identify themselves in abstracts. Another committee member must review a committee member’s own proposal. Reserve a room and time before or after acceptance. The server checks the event dates, overlapping rooms and speaker availability, including concurrent bookings. For manually entered agenda items use the room as the track for conflict checks.

Invited speakers confirm attendance and consent to publish a name, title, biography and optional photo. They can share private slide and demo links and presentation requirements. Confirmed profiles appear in the speakers section. Timed talks appear in the agenda. A withdrawal releases the slot and removes the listing. Confirmed talks, public profiles and listed sponsors are maintained separately from the manual website entries. All respect the event and section visibility rules.

**Sponsors** can supply company and billing information and upload a logo. A public listing requires sponsor consent and committee approval. A public profile change requires approval again. Record the tier, currency, amount, due date and whether payment was received. Payment is handled outside AWS Day.

**Volunteers** can see their committee lead, duty, shift, meeting point and instructions. Include the group chat invitation in volunteer portal settings. The agreement explicitly describes the role as unpaid.

**Agreements** are specific to one event and application. Enter the terms, save a private draft, review the exact text, then sign and send it to the participant portal. A different person must countersign. Each signature records the verified email, typed name, explicit consent, UTC time and a SHA-256 digest of the document. Both parties can download the text and signing record. Withdraw an unsigned copy to replace it. Later changes preserve signed copies. Ask participants to download their copies before archiving the event.

**Committee** includes tasks with assignees and deadlines, meetings with agenda and notes, calendar downloads and a staff run of show. The committee can read the plan and members can update their assigned task status. Operations managers maintain the plan. Volunteer managers also see the assigned volunteer shifts on the run of show.

### Visibility and annual events

Each content section can be hidden, shown, or scheduled. The server evaluates opening and closing times on each page load and form submission in the selected event time zone. The opening minute is included and the closing minute excluded. The editor rejects missing daylight-saving minutes and uses the first occurrence of any repeated minute. Hidden content stays in the editor. Unpublishing a current event closes applications and restores a placeholder for new city sites.

Under **Public Facing → Event years**, the owner or Master Admin can archive the current year and start a later one. Confirm the year before continuing. Published editions freeze only the currently visible content at `/past-events/YYYY/` and disable applications and RSVP. The footer lists published editions. Draft archives remain private. Participant records and communications are kept in the old edition. The owner and Master Admin can view those records read-only. Committee responsibilities carry forward. A GitHub connection does not.

The first edition retains the original storage keys. Subsequent editions have separate partitions. No bulk data migration is required.

## Access and transfers

A verified Master Admin can see the city request queue and every approved workspace. Reviewers can decide requests. Their city access comes from their own memberships.

Each city has one City Owner. Only the owner or Master Admin can manage the team and transfer ownership. In **Permissions**, assign any combination of six responsibilities or choose a single restricted role.

| Responsibility | Access |
| --- | --- |
| Event website | Edit, publish, upload photos and manage the agenda, speaker profiles and sponsor logos |
| Speakers | Manage the call, review proposals, schedule accepted talks and communicate with speakers |
| Sponsors | Review profiles, manage listings, issue contracts, track payments and contact sponsors |
| Volunteers | Review signups, assign shifts, issue agreements and contact volunteers |
| Communications | Use the shared mailbox and post announcements to any approved group without viewing individual applications |
| Committee operations | Assign duties and manage tasks, meetings and the event-day plan |

The restricted roles are **Evaluator** for assigned ballots, **Read-only committee** for the committee plan and **Developer** for public feeds and embed instructions. Each excludes other responsibilities and access to participant management.

Speakers access alone allows a member to schedule accepted talks. The website editor controls when the entire agenda is visible. Explicit permission lists carry forward unchanged. Unrestricted co-organizers have all six responsibilities. To transfer ownership, choose an existing co-organizer and confirm. The former owner becomes an unrestricted co-organizer. Application history stays with the original applicant.

A speaker, volunteer or sponsor can see their own submissions. Approval unlocks instructions and announcements for that role in that city. Public event pages require no login.

### Optional GitHub updates

The web editor works without GitHub. After publishing an event, the owner or Master Admin can open **Permissions → Advanced · GitHub publishing**. Choose a repository and branch, download the workflow and example event JSON, and follow the instructions in the panel. The organizer app verifies the GitHub Actions identity and invokes the web service directly. Updates can change only supported public content fields. The workflow cannot change publication status, visibility windows, committee access, participant records or private instructions. Transferring ownership or starting a new year revokes the connection. The legacy S3 publishing path has its own separate activation setting.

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
