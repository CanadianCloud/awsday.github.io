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

export async function createSesMailer(fromEmail) {
  const { SESv2Client, SendEmailCommand } = await import('@aws-sdk/client-sesv2');
  const client = new SESv2Client({ maxAttempts: 2 });
  return {
    async send({ to, subject, body, calendar, csv }) {
      await client.send(new SendEmailCommand({
        FromEmailAddress: fromEmail,
        Destination: { ToAddresses: [to] },
        Content: { Simple: {
          Subject: { Data: subject, Charset: 'UTF-8' },
          Body: { Text: { Data: body, Charset: 'UTF-8' } },
          ...(calendar ? { Attachments: [{ RawContent: Buffer.from(calendar), FileName: 'aws-day.ics',
            ContentType: 'text/calendar; charset=UTF-8; method=PUBLISH', ContentTransferEncoding: 'BASE64' }] } : {}),
          ...(csv ? { Attachments: [{ RawContent: Buffer.from(csv.data), FileName: csv.name,
            ContentType: 'text/csv; charset=UTF-8', ContentTransferEncoding: 'BASE64' }] } : {}),
        } },
      }), { abortSignal: AbortSignal.timeout(2800) });
    },
  };
}
