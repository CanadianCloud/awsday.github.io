# Running a call for speakers on AWS Day

Sign in to the [organizer portal](https://awsday.org/organize/) with your email code. Choose a city. All the steps below work in the browser without a GitHub account. Your role determines which tools appear.

## Before opening the call

1. Under **Public Facing → Event website**, set the event dates and time zone. On a new site you can start with a private example or copy the setup from another city you own. Replace the sample content before publishing. For a returning city, **Public Facing → Event years** lets the owner archive the current edition and start a new draft with the prior setup.
2. In **Speakers → Speaker proposals**, open **Submission form and invitations**. Choose branding, submission limits, co-speaker limits, editing rules, receipts and organizer notifications. Add session, speaker and follow-up questions. Place a choice or consent before any question that depends on it. Mark fields for public display and review separately. Leave personal details private.
3. Set the call's opening and closing times in the event time zone and publish the site. Keep the schedule hidden while you build it. Check the public call in a signed-out window. Speakers can save the deadline to their calendar. The submission gallery is optional and requires speaker consent.
4. For an exception, create a private submission link under **Private submissions after the deadline**. Share it privately and revoke it when finished. A private link still requires a verified account.
5. In **Permissions**, give reviewers the dedicated **Evaluator** role if their access should be limited to ballots. Speaker managers have broader access. **Read-only committee** covers the operations plan. **Developer** covers public feeds and embedding.

## From submission to program

Open **Speakers** for proposals and speaker tools. Choose **Public Facing → Schedule builder** to arrange the program.

- **Speakers** can save a draft, copy a previous proposal, invite co-speakers, track decisions, withdraw and reply privately. A representative can prepare a proposal for the named speaker to verify and submit. Co-speakers accept their invitations individually. Copies require fresh consent and new attachments.
- **Evaluations** supports star ratings, yes/no ballots and pairwise comparisons. Select proposals and reviewers, configure assignments and choose which fields appear. Open the plan, track votes and recusals, then close it and review or export the results. Duplicate a plan to run another round. Blind ballots hide structured identity fields. Free text can still identify an author.
- **Speaker proposals** includes filtering, editing, internal tags, flags, comments, history, manual spam review, waitlisting and bulk decisions. Check the selected proposals and email option before applying a decision. A different committee member should handle your own talk.
- **Speaker tools** contains decision email templates, a speaker alert, calendar attachments, a communication log and media downloads. Use `{name}`, `{title}` and `{event}` in templates. Decision feedback goes to the applicant. Private committee notes stay internal. If you enable calendar attachments, recent slot changes can accompany the next private chat summary for that proposal. A schedule change alone sends no email. Send the speaker a chat message within seven days of a change to include the calendar. Open **Communications → Announcements → New announcement** and choose **Speakers** to post an update in approved speakers’ portals. Choose **Email and portal announcement** to send a copy to each approved speaker. Keep the tab open until delivery completes and check for any failures. The log records speaker correspondence and handoff to the mail service. It excludes account security messages and combined daily notifications and cannot establish inbox delivery.
- **Schedule builder** lets you drag a talk or choose the day, room and start and end times. Review conflicts and save. Add registration, breaks and other manual blocks under **Event website**. Website managers can configure rooms, colors, streams and recordings. The server also checks bookings outside the current view.
- **Invited speakers** confirm participation and their public profile. Use private follow-up questions for travel or presentation details. Confirmation adds the profile. A scheduled, confirmed talk joins the agenda. Section visibility controls when the public sees each. Withdrawal removes the listing and releases the slot.

## Attendees and publishing

Open **Attendee app** to set the app name, icon, color and feedback preference. Preview the draft at a chosen event-local time. Check when your agenda becomes visible before advertising the link. The preview runs in the organizer portal and keeps ratings disabled.

A published city with a visible agenda links to `https://<city>.awsday.org/attend/`. Attendees can install the web app where supported, see local times, favorite talks and save the schedule for offline use. Favorites and offline copies stay on that device. Reconnect for changes. Offline copies cannot be recalled while a device stays disconnected.

With feedback enabled, print room or session QR codes and review results by session or pseudonymous browser ID. The most recent rating for a session from that browser counts. Clearing device data can reset the ID. Results can be exported as CSV.

Use **Feeds and embeds** for the iframe and public schedule files in JSON, XML, text and iCalendar. Use the print view and choose **Save as PDF** in the browser. Find **Meetups** under **Public Facing**.

## Speaker accounts and exports

[My talks and profile](https://awsday.org/organize/?library=1) brings together private reusable talks, event submissions, open AWS Day calls and a personal calendar subscription. Keep the subscription address private. Revoke or replace it if shared accidentally. Publishing a multilingual profile in the [AWS Day speaker directory](https://awsday.org/organize/?directory=1) requires separate consent. It can be withdrawn. Listings and discovery are specific to AWS Day.

Use CSV downloads for spreadsheets, the attachment ZIP for submitted files and **Speaker tools** for PNG banners and headshots. Some remote image hosts prevent downloading. Uploaded photos work directly. Check permission before sharing media. The city owner can opt in to emailed CSV updates for individual proposal changes. These are sent on changes, with no recurring digest. Handle all exports as private event data.

## Operating limits

- Each speaker has one autosaved draft per event edition. Unsubmitted drafts expire after 30 days of inactivity. Temporary uploads expire 30 days after upload.
- A form can have 30 extra questions and up to 10 co-speakers per proposal. New files can total 3 MB per save. File downloads require application access.
- A meetup series can add 24 dates at once and hold 120 dates per edition. Large review views load in multiple requests. A change during loading can require a refresh. Database, email and browser capacity still apply.
- Group sends process batches of 15. Check the log before retrying uncertain delivery. Keep the original event record when investigating a failed send.

## Optional sign-in providers for platform operators

Email codes work without external provider configuration. Eligible users can set a password after recent email verification. Platform administrators always use email codes. Optional account linking requires a new email-code sign-in and control of the provider account.

The Web service supports these confidential client registrations. Supply credentials through a secure deployment configuration. Keep client secrets out of source files, public assets and logs. The default stack does not provision provider registrations or supply these variables.

| Provider | Exact callback URL | Server environment variables |
| --- | --- | --- |
| Google | `https://awsday.org/api/federation/callback/google` | `PLATFORM_GOOGLE_CLIENT_ID` and `PLATFORM_GOOGLE_CLIENT_SECRET` |
| Microsoft work, school and personal | `https://awsday.org/api/federation/callback/microsoft` | `PLATFORM_MICROSOFT_CLIENT_ID` and `PLATFORM_MICROSOFT_CLIENT_SECRET` |

Follow the [AWS Secrets Manager setup instructions](infra/README.md) for deployment. A missing credential pair hides that provider. Verify linking, sign-in, disconnection and session revocation with non-administrator test accounts before announcing availability.
