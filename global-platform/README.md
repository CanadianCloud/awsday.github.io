# AWS Day organizer platform

AWS Day gives local AWS community organizers a public `city.awsday.org` event site and a private workspace. The global homepage uses the visual style of the Toronto, Victoria and Vancouver city sites and links visitors to those sites while their organizers migrate.

## Organizer workflow

1. [Request a city address](https://awsday.org/organize/?request=1). Sign in with an email code and provide the user group link and leadership evidence. Both organizer sites direct new requests to this one registry. Pending and approved city addresses are protected.
2. A platform administrator [reviews the request](https://awsday.org/organize/?admin=1). Approval creates the city and a public coming-soon page together. The owner receives an email with the website address and a link to the editor. Reviewers can retry a failed welcome from the reviewed list. Toronto, Victoria and Vancouver retain their existing Canadian sites until first publication.
3. Set up the event using the web editor. Add the date, time zone, venue and map, Luma or Meetup RSVP link, schedule, speaker profiles, sponsors and photo carousel. Upload images from the device or provide public HTTPS links. The browser resizes uploads before saving. Publish to list the city in the directory.
4. Review volunteer signups, sponsorship interest and session proposals. Publish role-specific instructions and announcements for approved participants. Optionally email the approved members of that role and share a volunteer group-chat link.
5. Add accepted talks and speakers to the event programme and publish it when ready.

### Visibility and annual events

Each content section can be hidden, shown, or scheduled. The server evaluates opening and closing times on each page load and form submission in the selected event time zone. The opening minute is included and the closing minute excluded. The editor rejects missing daylight-saving minutes and uses the first occurrence of any repeated minute. Hidden content stays in the editor. Unpublishing a current event closes applications and restores a placeholder for new city sites.

Under **Event years**, the owner or Master Admin can archive the current year and start a later one. Confirm the year before continuing. Published editions freeze only the currently visible content at `/past-events/YYYY/` and disable applications and RSVP. The footer lists published editions. Draft archives remain private. Participant records and communications are kept in the old edition. The owner and Master Admin can view those records read-only. Committee responsibilities carry forward. A GitHub connection does not.

The first edition retains the original storage keys. Subsequent editions have separate partitions. No bulk data migration is required.

## Access and transfers

A verified Master Admin can see the city request queue and every approved workspace. Reviewers can decide requests. Their city access comes from their own memberships.

Each city has one City Owner. Only the owner or Master Admin can manage the team and transfer ownership. In **Organizer team**, assign any combination of five responsibilities.

| Responsibility | Access |
| --- | --- |
| Event website | Edit, publish, upload photos and manage the agenda, speaker profiles and sponsor logos |
| Speakers | Manage speaker applications and their deadlines, review proposals, post instructions and contact approved speakers |
| Sponsors | Manage sponsorship enquiries, sponsor portal settings and updates |
| Volunteers | Manage signups, volunteer portal settings and updates |
| Communications | Send updates to any approved group without viewing individual applications |

Grant both Event website and Speakers to someone who reviews proposals and schedules accepted talks. Existing co-organizers retain their previous access until their permissions are edited. To transfer ownership, choose an existing co-organizer and confirm. The former owner becomes a co-organizer with all five responsibilities. Application history stays with the original applicant.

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

For the optional browser workflow, set `AWS_DAY_PLAYWRIGHT_MODULE` to an installed Playwright package entry point. Set `AWS_DAY_CHROME` to an existing Chrome executable if you are using a system browser. The automated tests use a captured mailbox and synthetic email addresses.

## Production

Follow the [AWS deployment instructions](infra/README.md) to stage the application and verify domain and SES readiness before switching traffic. The canonical site is `https://awsday.org`, with published cities under `https://<city>.awsday.org`.

The apex and `www` hosts on `awsday.ca`, `awsdays.com` and `awsday.net` redirect to the canonical hostname. Existing city subdomains on `awsday.ca` have independent DNS records and retain their event pages and archives. Email DNS records remain in place for `info@awsday.ca`.
