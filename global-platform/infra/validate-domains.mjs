import { execFileSync } from 'node:child_process';
import { resolveNs } from 'node:dns/promises';

const sites = ['awsday.org', 'awsdays.com', 'awsday.net'];
const appRegion = process.env.AWS_DAY_REGION ?? 'ca-central-1';
const certificateArn = process.argv[2] ?? process.env.AWS_DAY_CERTIFICATE_ARN;
const withoutDot = (name) => name.toLowerCase().replace(/\.$/, '');

function aws(...args) {
  return JSON.parse(execFileSync('aws', [...args, '--no-cli-pager', '--output', 'json'], { encoding: 'utf8' }));
}

function ensure(condition, message) {
  if (!condition) throw new Error(message);
}

async function publishValidationRecords() {
  ensure(/^arn:aws:acm:us-east-1:[0-9]{12}:certificate\/[0-9a-f-]+$/.test(certificateArn ?? ''), 'Pass the AWS Day certificate ARN in us-east-1.');
  const { Certificate: certificate } = aws('acm', 'describe-certificate', '--region', 'us-east-1', '--certificate-arn', certificateArn);
  ensure(certificate.DomainName === 'awsday.org', 'The certificate must belong to awsday.org.');
  ensure(certificate.DomainValidationOptions.every((item) => item.ResourceRecord), 'ACM validation records are still being prepared. Try again shortly.');
  const { DkimAttributes } = aws('sesv2', 'get-email-identity', '--region', appRegion, '--email-identity', 'awsday.org');
  ensure(DkimAttributes?.Tokens?.length, 'Create an SES domain identity for awsday.org before publishing validation records.');
  const wanted = new Map(certificate.DomainValidationOptions.map(({ ResourceRecord }) =>
    [withoutDot(ResourceRecord.Name), ResourceRecord.Value]));
  const signingZone = DkimAttributes.SigningHostedZone ?? 'dkim.amazonses.com';
  for (const token of DkimAttributes.Tokens) wanted.set(token + '._domainkey.awsday.org', token + '.' + withoutDot(signingZone) + '.');

  const { HostedZones } = aws('route53', 'list-hosted-zones');
  for (const site of sites) {
    const records = [...wanted].filter(([name]) => name.endsWith('.' + site));
    if (!records.length) continue;
    const zones = HostedZones.filter((zone) => withoutDot(zone.Name) === site && !zone.Config.PrivateZone);
    ensure(zones.length === 1, 'Expected one public hosted zone for ' + site + '.');
    const id = zones[0].Id.split('/').at(-1);
    const { DelegationSet } = aws('route53', 'get-hosted-zone', '--id', id);
    const delegation = (await resolveNs(site)).map(withoutDot).sort();
    ensure(JSON.stringify(delegation) === JSON.stringify(DelegationSet.NameServers.map(withoutDot).sort()), 'Wrong DNS delegation for ' + site + '.');
    const { ResourceRecordSets } = aws('route53', 'list-resource-record-sets', '--hosted-zone-id', id);
    const changes = [];
    for (const [name, value] of records) {
      const existing = ResourceRecordSets.find((record) => withoutDot(record.Name) === name && record.Type === 'CNAME');
      if (existing) {
        ensure(withoutDot(existing.ResourceRecords?.[0]?.Value ?? '') === withoutDot(value), 'Conflicting CNAME at ' + name + '.');
        continue;
      }
      changes.push({ Action: 'CREATE', ResourceRecordSet: { Name: name + '.', Type: 'CNAME', TTL: 300, ResourceRecords: [{ Value: value }] } });
    }
    if (changes.length) {
      const { ChangeInfo } = aws('route53', 'change-resource-record-sets', '--hosted-zone-id', id,
        '--change-batch', JSON.stringify({ Comment: 'AWS Day ACM and SES domain validation', Changes: changes }));
      console.log(site, ChangeInfo.Status, ChangeInfo.Id);
    }
  }
}

try {
  await publishValidationRecords();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
