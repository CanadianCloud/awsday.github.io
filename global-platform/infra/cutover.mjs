import { execFileSync } from 'node:child_process';
import { resolveNs } from 'node:dns/promises';
import { readFileSync, writeFileSync } from 'node:fs';

const domains = ['awsday.org', 'awsday.ca', 'awsdays.com', 'awsday.net'];
const webTypes = new Set(['A', 'AAAA', 'CNAME']);
const cloudfrontZone = 'Z2FDTNDATAQYW2';
const trimDot = (name) => name.toLowerCase().replace(/\\052/g, '*').replace(/\.$/, '');
const hostsFor = (domain) => [
  domain, 'www.' + domain, ...(domain === 'awsday.org' ? ['*.awsday.org'] : []),
];

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

function aws(...args) {
  return JSON.parse(execFileSync('aws', [...args, '--output', 'json', '--no-cli-pager'], {
    encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
  }));
}

function distributionFor(id, names) {
  requireCondition(/^[A-Z0-9]{8,32}$/.test(id), 'Enter a CloudFront distribution ID.');
  const { Distribution: distribution } = aws('cloudfront', 'get-distribution', '--id', id);
  const { Aliases, Enabled } = distribution.DistributionConfig;
  const aliases = new Set(Aliases.Items ?? []);
  requireCondition(Enabled && distribution.Status === 'Deployed' && names.every((name) => aliases.has(name)),
    'Wait for the enabled CloudFront distribution to deploy all selected domain aliases.');
  return {
    name: distribution.DomainName,
    ipv6: distribution.DistributionConfig.IsIPV6Enabled,
  };
}

async function assertDelegation(id, domain) {
  const { HostedZone, DelegationSet } = aws('route53', 'get-hosted-zone', '--id', id);
  requireCondition(!HostedZone.Config.PrivateZone && trimDot(HostedZone.Name) === domain,
    'Unexpected Route 53 zone for ' + domain + '.');
  const actual = (await resolveNs(domain)).map(trimDot).sort();
  const expected = DelegationSet.NameServers.map(trimDot).sort();
  requireCondition(JSON.stringify(actual) === JSON.stringify(expected),
    domain + ' is delegated to another DNS provider or zone.');
}

function selectRecords(id, hosts) {
  const { ResourceRecordSets: records } = aws('route53', 'list-resource-record-sets', '--hosted-zone-id', id);
  const selected = records.filter((record) => hosts.includes(trimDot(record.Name)) && webTypes.has(record.Type));
  requireCondition(!selected.some((record) => record.SetIdentifier || record.TrafficPolicyInstanceId),
    'Review the existing routing policy in ' + id + ' before changing it.');
  return selected;
}

function equivalent(first, second) {
  function sortFields(record) {
    const normalized = { ...record, Name: trimDot(record.Name) };
    if (record.AliasTarget) {
      normalized.AliasTarget = { ...record.AliasTarget, DNSName: trimDot(record.AliasTarget.DNSName) };
    }
    if (record.ResourceRecords) {
      normalized.ResourceRecords = [...record.ResourceRecords].sort((a, b) => a.Value.localeCompare(b.Value));
    }
    return JSON.stringify(normalized, (_, item) =>
      item && typeof item === 'object' && !Array.isArray(item)
        ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
        : item);
  }
  return JSON.stringify(first.map(sortFields).sort()) === JSON.stringify(second.map(sortFields).sort());
}

function recordKey(record) {
  return trimDot(record.Name) + ' ' + record.Type;
}

function changesFrom(current, target) {
  const destination = new Set(target.map(recordKey));
  return [
    ...current.filter((record) => !destination.has(recordKey(record)))
      .map((ResourceRecordSet) => ({ Action: 'DELETE', ResourceRecordSet })),
    ...target.map((ResourceRecordSet) => ({ Action: 'UPSERT', ResourceRecordSet })),
  ];
}

async function plan(id, file, selected) {
  requireCondition(selected.length && selected.every((name) => domains.includes(name)), 'Select AWS Day domains only.');
  requireCondition(new Set(selected).size === selected.length, 'Select each domain once.');
  const distribution = distributionFor(id, selected.flatMap(hostsFor));
  const { HostedZones } = aws('route53', 'list-hosted-zones');
  const zones = [];
  for (const domain of selected) {
    const matches = HostedZones.filter((zone) => trimDot(zone.Name) === domain && !zone.Config.PrivateZone);
    requireCondition(matches.length === 1, 'Exactly one public Route 53 hosted zone must match ' + domain + '.');
    const zoneId = matches[0].Id.split('/').at(-1);
    await assertDelegation(zoneId, domain);
    const hosts = hostsFor(domain);
    const before = selectRecords(zoneId, hosts);
    const types = distribution.ipv6 ? ['A', 'AAAA'] : ['A'];
    const after = hosts.flatMap((name) => types.map((type) => ({
      Name: name + '.',
      Type: type,
      AliasTarget: {
        HostedZoneId: cloudfrontZone,
        DNSName: distribution.name + '.',
        EvaluateTargetHealth: false,
      },
    })));
    zones.push({ domain, zoneId, before, after });
  }
  writeFileSync(file, JSON.stringify({ distributionId: id, zones }, null, 2) + '\n', { flag: 'wx' });
  console.log('Saved DNS changes and rollback records to', file);
  for (const zone of zones) console.log(zone.domain, zone.zoneId, changesFrom(zone.before, zone.after).map((c) => c.Action + ' ' + recordKey(c.ResourceRecordSet)).join(', '));
}

async function apply(file, revert) {
  const { distributionId, zones } = JSON.parse(readFileSync(file, 'utf8'));
  requireCondition(Array.isArray(zones) && zones.length && zones.every(({ domain }) => domains.includes(domain)), 'Use an AWS Day cutover plan.');
  const orderedZones = revert ? [...zones].reverse() : zones;
  if (!revert) distributionFor(distributionId, zones.flatMap(({ domain }) => hostsFor(domain)));
  const batches = [];
  for (const { domain, zoneId, before, after } of orderedZones) {
    await assertDelegation(zoneId, domain);
    const hosts = hostsFor(domain);
    requireCondition([...before, ...after].every((r) => hosts.includes(trimDot(r.Name)) && webTypes.has(r.Type)),
      'The plan includes records outside the AWS Day web hostnames.');
    const current = selectRecords(zoneId, hosts);
    const source = revert ? after : before;
    const target = revert ? before : after;
    if (equivalent(current, target)) continue;
    requireCondition(equivalent(current, source), 'DNS changed since planning for ' + domain + '. Create a fresh plan or reconcile the records first.');
    batches.push({ domain, zoneId, changes: changesFrom(current, target) });
  }
  for (const { domain, zoneId, changes } of batches) {
    const { ChangeInfo } = aws('route53', 'change-resource-record-sets', '--hosted-zone-id', zoneId,
      '--change-batch', JSON.stringify({ Comment: 'AWS Day web domain cutover', Changes: changes }));
    console.log(domain, ChangeInfo.Status, ChangeInfo.Id);
  }
}

try {
  const [command, arg1, arg2, ...selected] = process.argv.slice(2);
  if (command === 'plan' && arg1 && arg2) {
    await plan(arg1, arg2, selected.length ? selected : domains);
  } else if ((command === 'apply' || command === 'rollback') && arg1 && !arg2) {
    await apply(arg1, command === 'rollback');
  } else {
    throw new Error('Usage: node infra/cutover.mjs plan DISTRIBUTION_ID PLAN.json [domains...] | apply PLAN.json | rollback PLAN.json');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
