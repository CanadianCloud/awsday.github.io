import { mailCity } from './mail-address.mjs';
import { setTimeout as delay } from 'node:timers/promises';

export class WriteConflict extends Error {}
export class TransactionInProgress extends WriteConflict {}

export function createMemoryStore() {
  const rows = new Map();
  const key = (pk, sk) => JSON.stringify([pk, sk]);

  function transact(writes) {
    for (const { pk, sk, version } of writes) {
      const current = rows.get(key(pk, sk));
      if ((version === null && current) || (typeof version === 'string' && current?.version !== version)) {
        throw new WriteConflict();
      }
    }
    for (const { pk, sk, item, check } of writes) {
      if (check) continue;
      if (item) rows.set(key(pk, sk), structuredClone({ ...item, pk, sk }));
      else rows.delete(key(pk, sk));
    }
  }

  return {
    async get(pk, sk) {
      return structuredClone(rows.get(key(pk, sk)) ?? null);
    },
    async list(pk, prefix = '') {
      return [...rows.values()]
        .filter((row) => row.pk === pk && row.sk.startsWith(prefix))
        .sort((a, b) => a.sk.localeCompare(b.sk))
        .map((row) => structuredClone(row));
    },
    async page(pk, after, limit) {
      const remaining = (await this.list(pk)).filter(item => !after || item.sk > after);
      return { items: remaining.slice(0, limit), more: remaining.length > limit };
    },
    async write(...writes) {
      transact(writes);
    },
  };
}

export async function createDynamoStore(tableName) {
  const [{ DynamoDBClient }, dynamo] = await Promise.all([
    import('@aws-sdk/client-dynamodb'),
    import('@aws-sdk/lib-dynamodb'),
  ]);
  const client = dynamo.DynamoDBDocumentClient.from(new DynamoDBClient({}), {
    marshallOptions: { removeUndefinedValues: true },
  });

  function toWrite({ pk, sk, item, version, check }) {
    const options = { TableName: tableName };
    if (version === null) {
      options.ConditionExpression = 'attribute_not_exists(pk)';
    } else if (typeof version === 'string') {
      options.ConditionExpression = '#version = :version';
      options.ExpressionAttributeNames = { '#version': 'version' };
      options.ExpressionAttributeValues = { ':version': version };
    }
    if (check) return { ConditionCheck: { ...options, Key: { pk, sk } } };
    return item
      ? { Put: { ...options, Item: { ...item, pk, sk } } }
      : { Delete: { ...options, Key: { pk, sk } } };
  }

  return {
    async get(pk, sk) {
      const result = await client.send(new dynamo.GetCommand({
        TableName: tableName,
        Key: { pk, sk },
        ConsistentRead: true,
      }));
      return result.Item ?? null;
    },
    async page(pk, after, limit) {
      const result = await client.send(new dynamo.QueryCommand({
        TableName: tableName,
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: { ':pk': pk },
        ExclusiveStartKey: after ? { pk, sk: after } : undefined,
        ConsistentRead: true,
        Limit: limit,
      }));
      return { items: result.Items ?? [], more: !!result.LastEvaluatedKey };
    },
    async list(pk, prefix = '') {
      const items = [];
      let nextKey;
      do {
        const result = await client.send(new dynamo.QueryCommand({
          TableName: tableName,
          KeyConditionExpression: prefix ? 'pk = :pk AND begins_with(sk, :prefix)' : 'pk = :pk',
          ExpressionAttributeValues: prefix ? { ':pk': pk, ':prefix': prefix } : { ':pk': pk },
          ExclusiveStartKey: nextKey,
          ConsistentRead: true,
        }));
        items.push(...(result.Items ?? []));
        nextKey = result.LastEvaluatedKey;
      } while (nextKey);
      return items;
    },
    async write(...writes) {
      const operations = writes.map(toWrite);
      try {
        if (operations.length === 1 && !operations[0].ConditionCheck) {
          const [operation] = operations;
          const command = operation.Put
            ? new dynamo.PutCommand(operation.Put)
            : new dynamo.DeleteCommand(operation.Delete);
          await client.send(command);
        } else {
          await client.send(new dynamo.TransactWriteCommand({ TransactItems: operations }));
        }
      } catch (error) {
        const conditionalWrite = error.name === 'ConditionalCheckFailedException';
        const reasons = error.name === 'TransactionCanceledException' ? error.CancellationReasons ?? [] : [];
        if (reasons.some(({ Code }) => Code === 'TransactionConflict')) throw new TransactionInProgress();
        if (conditionalWrite || reasons.some(({ Code }) => Code === 'ConditionalCheckFailed')) throw new WriteConflict();
        throw error;
      }
    },
  };
}

export function sesMessage(fromEmail, { from, to, subject, body, calendar, csv, attachments, inReplyTo, references }) {
  if (from && !mailCity(from)) throw new Error('Invalid city sender.');
  const ids = [...new Set([...(references ?? []), inReplyTo])]
    .filter(id => typeof id === 'string' && /^[^\s<>\x00-\x1f\x7f]{1,230}@[^\s<>\x00-\x1f\x7f]{1,62}$/.test(id))
    .slice(-3);
  const headers = [];
  if (inReplyTo && ids.includes(inReplyTo)) headers.push({ Name: 'In-Reply-To', Value: '<' + inReplyTo + '>' });
  if (ids.length) headers.push({ Name: 'References', Value: ids.map(id => '<' + id + '>').join(' ') });
  return {
    FromEmailAddress: from || fromEmail,
    ...(from ? { ReplyToAddresses: [from] } : {}),
    Destination: { ToAddresses: [to] },
    Content: { Simple: {
      Subject: { Data: subject.replace(/[\r\n]+/g, ' '), Charset: 'UTF-8' },
      Body: { Text: { Data: body, Charset: 'UTF-8' } },
      ...(headers.length ? { Headers: headers } : {}),
      ...(calendar ? { Attachments: [{ RawContent: Buffer.from(calendar), FileName: 'aws-day.ics',
        ContentType: 'text/calendar; charset=UTF-8; method=PUBLISH', ContentTransferEncoding: 'BASE64' }] } : {}),
      ...(csv ? { Attachments: [{ RawContent: Buffer.from(csv.data), FileName: csv.name,
        ContentType: 'text/csv; charset=UTF-8', ContentTransferEncoding: 'BASE64' }] } : {}),
      ...(attachments?.length ? { Attachments: attachments.map(file => ({
        RawContent: file.bytes, FileName: file.name, ContentType: file.type,
        ContentDisposition: 'ATTACHMENT', ContentTransferEncoding: 'BASE64',
      })) } : {}),
    } },
  };
}

export async function createSesMailer(fromEmail) {
  const { SESv2Client, SendEmailCommand } = await import('@aws-sdk/client-sesv2');
  // SES SendEmail has no idempotency token. A timeout must not silently resend a message.
  const client = new SESv2Client({ maxAttempts: 1 });
  // Pace city traffic below the regional sending quota, leaving capacity for
  // sign-in codes. Only retry explicit throttles, never ambiguous timeouts.
  let availableAt = 0;
  return {
    async send(message) {
      const payload = sesMessage(fromEmail, message);
      if (message.from || message.opportunityAlert) {
        const start = Math.max(Date.now(), availableAt);
        availableAt = start + 125;
        if (start > Date.now()) await delay(start - Date.now());
      }
      for (let attempt = 0; ; attempt++) {
        try {
          const response = await client.send(new SendEmailCommand(payload),
            { abortSignal: AbortSignal.timeout(message.attachments?.length ? 10000 : 4500) });
          return { messageId: response.MessageId + '@' + await client.config.region() + '.amazonses.com' };
        } catch (error) {
          if (attempt >= 2 || error.$metadata?.httpStatusCode !== 429) throw error;
          await delay(1000 * (attempt + 1));
        }
      }
    },
  };
}
