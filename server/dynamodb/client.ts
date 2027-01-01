import {
    CreateTableCommand,
    DescribeTableCommand,
    DescribeTimeToLiveCommand,
    DynamoDBClient,
    ResourceInUseException,
    ResourceNotFoundException,
    TransactionCanceledException,
    UpdateTimeToLiveCommand,
    waitUntilTableExists,
} from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";

const client = new DynamoDBClient({
    region: "local",
    endpoint: "http://127.0.0.1:8000",
    credentials: { accessKeyId: "local", secretAccessKey: "local" },
    maxAttempts: 6,
});

export const db = DynamoDBDocumentClient.from(client);
export const journalExpiry = "journal_expires_at";
export const tables = {
    users: "ideal-guacamole-users",
    usernames: "ideal-guacamole-usernames",
    sessions: "ideal-guacamole-sessions",
    histories: "ideal-guacamole-food-histories",
    foods: "ideal-guacamole-foods",
    recipes: "ideal-guacamole-recipes",
    ingredients: "ideal-guacamole-recipe-ingredients",
    meals: "ideal-guacamole-meals",
    sync: "ideal-guacamole-sync",
} as const;

export const entityTables = [
    tables.histories,
    tables.foods,
    tables.recipes,
    tables.ingredients,
    tables.meals,
] as const;

export type ItemKey = Record<string, string>;

/** Reads a table description, including tables still being created. */
async function describeTable(name: string) {
    try {
        const { Table } = await client.send(
            new DescribeTableCommand({ TableName: name }),
        );
        return Table;
    } catch (error) {
        if (error instanceof ResourceNotFoundException) return undefined;
        throw error;
    }
}

/** Creates one local table with a string partition key and optional sort key. */
async function ensureTable(name: string, keys: string[]) {
    const existing = await describeTable(name);
    if (existing?.TableStatus === "ACTIVE") return;
    if (!existing) {
        try {
            await client.send(
                new CreateTableCommand({
                    TableName: name,
                    KeySchema: keys.map((AttributeName, index) => ({
                        AttributeName,
                        KeyType: index === 0 ? "HASH" : "RANGE",
                    })),
                    AttributeDefinitions: keys.map((AttributeName) => ({
                        AttributeName,
                        AttributeType: "S",
                    })),
                    BillingMode: "PAY_PER_REQUEST",
                }),
            );
        } catch (error) {
            if (!(error instanceof ResourceInUseException)) throw error;
        }
    }
    await waitUntilTableExists(
        { client, maxWaitTime: 30 },
        { TableName: name },
    );
}

/** Creates the normalized DynamoDB Local tables before the API serves requests. */
export async function ensureTables() {
    await Promise.all([
        ensureTable(tables.users, ["id"]),
        ensureTable(tables.usernames, ["username"]),
        ensureTable(tables.sessions, ["id"]),
        ...entityTables.map((name) =>
            ensureTable(name, [
                "user_id",
                name === tables.ingredients ? "ingredient_key" : "id",
            ]),
        ),
        ensureTable(tables.sync, ["user_id", "record_id"]),
    ]);
    await ensureJournalExpiry();
}

/** Enables automatic cleanup for expired change-log records. */
async function ensureJournalExpiry() {
    /** Checks whether the sync table already uses the change log's TTL field. */
    async function expiryEnabled() {
        const { TimeToLiveDescription } = await client.send(
            new DescribeTimeToLiveCommand({
                TableName: tables.sync,
            }),
        );
        return (
            TimeToLiveDescription?.AttributeName === journalExpiry &&
            ["ENABLING", "ENABLED"].includes(
                TimeToLiveDescription.TimeToLiveStatus ?? "",
            )
        );
    }
    if (await expiryEnabled()) return;
    try {
        await client.send(
            new UpdateTimeToLiveCommand({
                TableName: tables.sync,
                TimeToLiveSpecification: {
                    AttributeName: journalExpiry,
                    Enabled: true,
                },
            }),
        );
    } catch (error) {
        if (!(await expiryEnabled())) throw error;
    }
}

/** Reads one typed record by key with strong consistency. */
export async function getItem<T>(
    table: string,
    key: ItemKey,
): Promise<T | undefined> {
    const { Item } = await db.send(
        new GetCommand({
            TableName: table,
            Key: key,
            ConsistentRead: true,
        }),
    );
    return Item as T | undefined;
}

/** Identifies a transaction that lost a concurrent DynamoDB write race. */
export function transactionConflicted(error: unknown): boolean {
    return (
        error instanceof TransactionCanceledException &&
        Boolean(
            error.CancellationReasons?.some(
                ({ Code }) =>
                    Code === "ConditionalCheckFailed" ||
                    Code === "TransactionConflict",
            ),
        )
    );
}
