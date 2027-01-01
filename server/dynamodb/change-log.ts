import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import type { QueryCommandInput } from "@aws-sdk/lib-dynamodb";
import type { RevisionChanges, SyncEvent } from "../../shared/changes.ts";
import { db, journalExpiry, tables } from "./client.ts";
import type { EntityWrite } from "./entities.ts";

const eventsPerPart = 32;
const retainedDays = 90;
const maxRevisionsPerRead = 256;
const maxReadBytes = 2 * 1024 * 1024;

interface LogPart {
    revision: number;
    part: number;
    total: number;
    events: SyncEvent[];
}

/** Builds the sortable prefix for all log records belonging to a revision. */
function revisionKey(revision: number) {
    return `revision#${String(revision).padStart(16, "0")}#`;
}

/** Stores even an empty revision so readers can detect gaps in the log. */
export function journalWrites(
    ownerId: string,
    revision: number,
    events: SyncEvent[],
): EntityWrite[] {
    const total = Math.max(1, Math.ceil(events.length / eventsPerPart));
    const expiresAt =
        Math.floor(Date.now() / 1000) + retainedDays * 24 * 60 * 60;
    return Array.from({ length: total }, (_, part) => ({
        Put: {
            TableName: tables.sync,
            Item: {
                user_id: ownerId,
                record_id:
                    revisionKey(revision) + String(part).padStart(10, "0"),
                revision,
                part,
                total,
                events: events.slice(
                    part * eventsPerPart,
                    (part + 1) * eventsPerPart,
                ),
                [journalExpiry]: expiresAt,
            },
        },
    }));
}

/** Reads a complete interval of published revisions, or requests a fresh view. */
export async function readChanges(
    ownerId: string,
    since: number,
    through: number,
): Promise<RevisionChanges[] | null> {
    if (since === through) return [];
    if (since > through || through - since > maxRevisionsPerRead) return null;

    const revisions: RevisionChanges[] = [];
    let startKey: QueryCommandInput["ExclusiveStartKey"];
    let expectedRevision = since + 1;
    let expectedPart = 0;
    let totalParts = 0;
    let bytes = 0;
    let events: SyncEvent[] = [];

    do {
        const page = await db.send(
            new QueryCommand({
                TableName: tables.sync,
                KeyConditionExpression:
                    "user_id = :owner AND record_id BETWEEN :start AND :end",
                ExpressionAttributeValues: {
                    ":owner": ownerId,
                    ":start": revisionKey(since + 1),
                    ":end": revisionKey(through) + "~",
                },
                ConsistentRead: true,
                ExclusiveStartKey: startKey,
            }),
        );

        for (const part of (page.Items as LogPart[] | undefined) ?? []) {
            if (
                part.revision !== expectedRevision ||
                part.part !== expectedPart
            )
                return null;
            if (expectedPart === 0) totalParts = part.total;
            if (part.total !== totalParts || totalParts < 1) return null;

            bytes += Buffer.byteLength(JSON.stringify(part.events));
            if (bytes > maxReadBytes) return null;
            events.push(...part.events);
            expectedPart++;

            if (expectedPart === totalParts) {
                revisions.push({ revision: expectedRevision, events });
                expectedRevision++;
                expectedPart = 0;
                events = [];
            }
        }
        startKey = page.LastEvaluatedKey;
    } while (startKey);

    return expectedRevision === through + 1 && expectedPart === 0
        ? revisions
        : null;
}
