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
