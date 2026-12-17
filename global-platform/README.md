# AWS Day organizer platform

AWS Day gives local AWS community organizers a public `city.awsday.org` event site and a private workspace. The global homepage uses the visual style of the Toronto, Victoria and Vancouver city sites and links visitors to those sites while their organizers migrate.

## Organizer workflow

1. Sign in using a code sent to your email, then request a city address.
2. A platform administrator approves the request. Toronto, Victoria and Vancouver are reserved for the teams already running those sites.
3. Add trusted co-organizers by email, then set up and publish the current event. Add its date and time zone, venue and map, Luma or Meetup RSVP link, schedule, speakers and sponsors. Open each participant application when it is ready.
4. Review volunteer signups, sponsorship interest and session proposals. Publish role-specific instructions and announcements for approved participants. Optionally email the approved members of that role and share a volunteer group-chat link.
5. Add accepted talks and speakers to the event programme and publish it when ready.

The first release supports one current event per city. Speaker management includes a call for proposals, scoring, private review notes, decisions and programme publishing. The portal records a shared score and decision per submission.

## Access and transfers

A verified Master Admin can see the city request queue and every approved workspace. Reviewers can decide requests. Their city access comes from their own memberships.

Each city has one City Owner. The owner and Co-organizers share event publishing, application review and update permissions. Only the owner or Master Admin can add or remove Co-organizers and transfer ownership. In the city team, choose **Transfer ownership** beside an existing Co-organizer and confirm. The former owner becomes a Co-organizer. An atomic update checks the city version and membership again at confirmation. Application history stays with the original applicant.

A speaker, volunteer or sponsor can see their own submissions. Approval unlocks instructions and announcements for that role in that city. Public event pages require no login.

The organizer app can register a city through a direct IAM-authorized Lambda invocation. The registration uses the approved application's ID to make retries safe after a transfer. An address already claimed by another application remains protected. The HTTP API has no registration route.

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
