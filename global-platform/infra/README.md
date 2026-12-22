# Deploy AWS Day

The stack runs the global homepage, city websites and private portals. It creates a CloudFront distribution, HTTP API, Lambda and DynamoDB table. The Lambda uses SES for sign-in codes and event updates. Deploy from the repository's `global-platform` directory in AWS CloudShell or another authenticated AWS CLI environment.

## Stage on CloudFront

Use Node.js 22 or later and set these variables with the actual AWS Day administrator and verified SES identity.

```sh
export AWS_DAY_REGION=ca-central-1
export AWS_DAY_ADMIN_EMAILS='admin@example.com'
export AWS_DAY_MASTER_ADMIN_EMAIL='master@example.com'
export AWS_DAY_REVIEW_EMAIL='reviewer@example.com'
export AWS_DAY_MAIL_FROM='events@awsday.org'
export AWS_DAY_MAIL_IDENTITY='awsday.org'
bash infra/deploy.sh
```

Open the `DistributionDomain` output and verify that the homepage, organizer sign-in and featured city links load. After SES is ready, sign in with the bootstrap administrator address and verify a real email code. Test a city request, approval, publication and recipient portal by using a test city before opening production traffic. The CloudFront preview serves published events at `/city/<slug>`.

Set `AWS_DAY_MASTER_ADMIN_EMAIL` to one verified address shared with the organizer app. Omitting it preserves the existing stack setting during updates. A new stack defaults to no Master Admin.

The review address receives new city requests and can sign in to approve or decline them. Requests include the current user group URL and the applicant's leadership verification notes.

SES must verify the selected sender in the application region and have production sending access before the custom domain release. A domain identity in SES gives you DKIM records to publish in DNS. Keep the current mail records, including the records used by `info@awsday.ca`.

## Attach the domains

Request or reuse a public ACM certificate in `us-east-1` that covers the names hosted on the distribution.

```text
awsday.org
*.awsday.org
awsdays.com
www.awsdays.com
awsday.net
www.awsday.net
```

For a new certificate, publish the ACM DNS validation CNAMEs in the authoritative DNS zones and wait for `ISSUED`. If a CloudFront alias already belongs to another distribution, identify and resolve the existing association before attaching it here.

The `awsday.ca` domain uses GoDaddy DNS. You can configure permanent HTTPS forwarding at GoDaddy after the new site is live. To serve `awsday.ca` and `www.awsday.ca` on CloudFront instead, include them on the certificate, set `AWS_DAY_INCLUDE_CA_ALIAS=true`, and configure the two web records at the authoritative provider.

```sh
export AWS_DAY_CERTIFICATE_ARN='arn:aws:acm:us-east-1:ACCOUNT:certificate/CERTIFICATE_ID'
bash infra/deploy.sh
```

## Switch production traffic

For domains delegated to Route 53 in this account, the cutover script inventories the A, AAAA and CNAME records at the selected names and saves the exact records for rollback. Replace `DISTRIBUTION_ID` with the stack's `DistributionId` output.

```sh
node infra/cutover.mjs plan DISTRIBUTION_ID awsday-org-dns.json awsday.org
node infra/cutover.mjs apply awsday-org-dns.json
```

Confirm `https://awsday.org/` and `https://www.awsday.org/` reach the new site, and that an approved, published test city works on its subdomain. Confirm that `https://toronto.awsday.org/`, `https://victoria.awsday.org/` and `https://vancouver.awsday.org/` reach the established city pages unless their teams have published new sites.

```sh
node infra/cutover.mjs plan DISTRIBUTION_ID awsday-redirect-dns.json awsdays.com awsday.net
node infra/cutover.mjs apply awsday-redirect-dns.json
```

Verify both apex and `www` for each redirect domain with HTTPS, then check Toronto, Victoria, and Vancouver on their original `.ca` subdomains. The app's redirects preserve paths and query strings. The script's DNS changes apply only to the listed web hostnames and the `*.awsday.org` record. Preserve each plan file for rollback.

```sh
node infra/cutover.mjs rollback awsday-redirect-dns.json
node infra/cutover.mjs rollback awsday-org-dns.json
```

For a domain delegated outside Route 53, use its provider's equivalent apex alias record to the CloudFront distribution and update only the named web records. Leave city and mail DNS in place. Verify every domain before considering the cutover complete.

## Committee email and Google Workspace

The domain MX stays on Google Workspace. Keep `support@awsday.org` as an active Gmail mailbox or group. Each approved city owns the matching address, such as `ottawa@awsday.org`, with no Google license or password per city. Keep the local part free in Workspace and reserve service names. The City Owner and Master Admin can grant **Communications** under **Organizer team → Edit responsibilities**. This grants shared mailbox access including private email recipients and attachments. Reading an application's private portal conversation also requires its participant role permission.

### Deployment

1. Use the existing active SES receipt rule set in Canada Central. On the first deployment, set `AWS_DAY_MAIL_RULE_SET` to its name. On later deploys, omitting it preserves the previous value. The stack adds a TLS-only rule for `awsday.org` without replacing or activating a different rule set. Leave the setting empty for an environment without inbound delivery.
2. Check that the domain identity is verified and DKIM signing is enabled. The web function and scheduled worker send as the approved city address. The shared domain sender remains available for sign-in and administration. SMTP replies to a city go to that same address. The web role has no access to the raw inbound email prefix.
3. Check the stack update, the enabled SES receipt rule and the five-minute EventBridge timer. Confirm the function versions use the same release package. Monitor the private failure queue and mail worker error logs. Failed asynchronous SES events retain their metadata in the queue for seven days. Raw MIME is in the encrypted bucket under `incoming/<SES message id>` for seven days, followed by S3 version cleanup. Retry failed receipts using the original event only, after resolving the issue. Existing Message-IDs are deduplicated per city and correspondent.

### One-time Gmail routing

Use [Google's split delivery instructions](https://knowledge.workspace.google.com/admin/gmail/advanced/send-email-to-2-email-systems-with-split-delivery). These steps require a Workspace Gmail administrator.

1. Confirm Gmail is active and `support@awsday.org` receives external mail. Keep any other organization addresses as active Gmail users, aliases or groups.
2. Under **Apps → Google Workspace → Gmail → Hosts**, add **AWS Day city mail** with the single host `inbound-smtp.ca-central-1.amazonaws.com`, port 25. Leave MX lookup off. Require TLS, a trusted CA and hostname verification. Test the TLS connection and save.
3. Under **Gmail → Routing → Routing**, add a rule for **Inbound** and **Internal – receiving**. Choose **Modify message → Change route → AWS Day city mail**. Keep the original envelope recipient and leave dual delivery off.
4. Under **Show options**, select **Unrecognized/Catch-all** (also called inactive and unrecognized accounts) only. Leave active users and groups unchecked. Under **Envelope filter → Only affect specific envelope recipients → Pattern match**, enter `(?i)^[a-z0-9][a-z0-9-]{0,62}@awsday[.]org$`. Confirm both restrictions before saving. The host definition alone does not redirect any messages. The pattern limits this rule to the exact awsday.org recipient domain, excluding subdomains and other Workspace domains. Save both the rule and the page. A stricter allowlist of individual approved cities requires updating the rule for each new city.
5. Confirm receipt from an authorized external test address and a Gmail user in the same organization. Verify the recipient, reply and thread in **Communications**. Confirm delivery to support still goes to Gmail. Do not use real participant addresses for tests.

An address already assigned in Workspace stays in Workspace. Unrecognized addresses reach the mail worker. It ignores reserved names, inactive cities and unknown recipients. A typo may therefore produce no bounce. For rollback, disable only the Google split-delivery rule first. Keep the current MX and other tenants' rules unchanged.

### Delivery and retention

The worker processes scheduled messages every five minutes. It rechecks access and event year before sending and sends separate copies to each recipient. Portal changes normally settle for ten minutes. New inbound mail triggers a notice at the next worker run for the current city owner and committee members with Communications access. The notice links to the city inbox and omits private message details. It includes any pending participant updates for that person. Mail in archived years and duplicate receipts do not trigger alerts.

The system sends at most one update notification across all roles per email and city edition per calendar day in the event time zone (UTC until configured). Further updates and new mail roll into the next day. Unread messages alone never trigger another reminder. Explicit correspondence, decisions sent immediately by an organizer, invitations and security codes are separate. The outbox shows email service acceptance, which does not confirm inbox delivery. Investigate unconfirmed batches before resending.

City conversations store text and up to five supported files totaling 2 MiB. The reader converts HTML to text. Messages larger than 12 MiB display an oversize notice, and the visible body is capped at 60,000 characters. The application ignores mail that fails SES spam scanning or lacks a successful virus scan. Trash is recoverable. Event archives are read-only for the owner and master administrator. Known replies to earlier editions stay with the original conversation.

## Optional Google and Microsoft sign-in

Register a confidential **Web** application with each provider you want to enable. Use the production origin and copy the callback exactly, without a trailing slash. The CloudFront preview is unsuitable for these registrations.

| Provider | Audience | Redirect URI | Secrets Manager name |
| --- | --- | --- | --- |
| [Google Auth Platform](https://console.cloud.google.com/auth/clients) | External, Web application | `https://awsday.org/api/federation/callback/google` | `awsday-global/oauth/google` |
| [Microsoft Entra](https://entra.microsoft.com/) | Any Entra ID tenant and personal Microsoft accounts, Web platform | `https://awsday.org/api/federation/callback/microsoft` | `awsday-global/oauth/microsoft` |

Google uses the `openid email` scopes. Configure the support address, authorized domain `awsday.org` and privacy policy in Google Auth Platform. For general use, publish the external app and complete any required verification. Microsoft uses the `common` authority and `openid` for work, school and personal accounts. Both use the authorization code flow. Leave implicit grants disabled.

In **AWS Secrets Manager**, in the stack account and region (normally `ca-central-1`), create one secret per provider using **Other type of secret** and the names above. Give each secret two case-sensitive string fields.

- `clientId` is the Google client ID or the Microsoft **Application (client) ID**.
- `clientSecret` is the provider's secret value. Microsoft displays the **Value** once. The **Secret ID** cannot authenticate the application.

Enter the values directly into Secrets Manager. Keep them out of chat, files, command arguments and deployment logs. Only the **secret names** go into the CloudFormation parameters `GoogleOAuthSecretName` and `MicrosoftOAuthSecretName`. CloudFormation needs access to resolve each selected secret. The Web function receives the resolved values in its environment, so restrict access to read its configuration. Its runtime role needs no new permissions.

On a new stack, both providers are disabled by default. When updating a stack, omitting a provider parameter preserves its current setting. An explicitly empty name disables that provider. For a full deployment, retain the production mail, administrator, certificate and domain variables from the earlier steps and set the desired names before running `bash infra/deploy.sh`.

```sh
export AWS_DAY_GOOGLE_OAUTH_SECRET_NAME=awsday-global/oauth/google
export AWS_DAY_MICROSOFT_OAUTH_SECRET_NAME=awsday-global/oauth/microsoft
```

For a credentials-only update, use the current stack template with these parameters and preserve the artifact key and all unrelated parameters. Check the change set for a Web function configuration update. Test each enabled option on [the portal](https://awsday.org/organize/) with a non-administrator account. Sign in by email code, connect the provider, sign out, sign in through the provider, then use a fresh email code to test disconnection. Platform administrators keep signing in by email code.

**Rotation.** Changing the stored value alone does not refresh the running function. Create a replacement secret with a suffix such as `-v2`, update that provider's stack parameter, verify sign-in, then retire the previous credential. Keep the existing provider registration and client ID so existing account links continue to work.
