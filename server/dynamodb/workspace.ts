import {
    DeleteCommand,
    PutCommand,
    TransactGetCommand,
    TransactWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { nutrientGoalFields, publicProfile } from "../../shared/model.ts";
import type { AppState } from "../../shared/model.ts";
import { syncEvents, workspaceChanges } from "../changes.ts";
import type {
    Account,
    DeviceCursor,
    SyncCheckpoint,
    WorkspaceCommit,
} from "../storage.ts";
import { journalWrites } from "./change-log.ts";
import { db, getItem, tables, transactionConflicted } from "./client.ts";
import { entityWrites, readEntityRows } from "./entities.ts";
import type { EntityWrite } from "./entities.ts";

const transactionLimit = 100;
const writeChunkSize = 32;
const maxWriteChunkBytes = 180 * 1024;
const profileGoalFields = ["calorie_goal", ...nutrientGoalFields] as const;

interface PendingWrite {
    id: string;
    next: number;
    chunks: number;
    deviceId: string;
    cursor: DeviceCursor;
}

interface VersionRecord {
    revision: number;
    pending_write?: PendingWrite;
}

interface WriteChunk {
    changes: EntityWrite[];
}

/** Keys the revision and optional write in progress. */
function versionKey(ownerId: string) {
    return { user_id: ownerId, record_id: "workspace" };
}

/** Keys the most recent acknowledged sequence for one device. */
function cursorKey(ownerId: string, deviceId: string) {
    return { user_id: ownerId, record_id: `device#${deviceId}` };
}

/** Keys a piece of a staged write that exceeds one DynamoDB transaction. */
function chunkKey(ownerId: string, writeId: string, index: number) {
    return { user_id: ownerId, record_id: `write#${writeId}#${index}` };
}

/** Builds a conditional revision write when no other commit is in progress. */
function versionWrite(
    ownerId: string,
    revision: number,
    next: VersionRecord,
): EntityWrite {
    const revisionMatches =
        revision === 0
            ? "(attribute_not_exists(#revision) OR #revision = :revision)"
            : "#revision = :revision";
    return {
        Put: {
            TableName: tables.sync,
            Item: { ...versionKey(ownerId), ...next },
            ConditionExpression: `${revisionMatches} AND attribute_not_exists(pending_write)`,
            ExpressionAttributeNames: { "#revision": "revision" },
            ExpressionAttributeValues: { ":revision": revision },
        },
    };
}

/** Writes the device cursor alongside the committed entity rows. */
function cursorWrite(
    ownerId: string,
    deviceId: string,
    cursor: DeviceCursor,
): EntityWrite {
    return {
        Put: {
            TableName: tables.sync,
            Item: { ...cursorKey(ownerId, deviceId), ...cursor },
        },
    };
}

/** Advances a staged write only if this worker still owns its current step. */
function advanceWrite(
    ownerId: string,
    job: PendingWrite,
    next: VersionRecord,
): EntityWrite {
    return {
        Put: {
            TableName: tables.sync,
            Item: { ...versionKey(ownerId), ...next },
            ConditionExpression:
                "pending_write.#id = :id AND pending_write.#next = :next",
            ExpressionAttributeNames: { "#id": "id", "#next": "next" },
            ExpressionAttributeValues: { ":id": job.id, ":next": job.next },
        },
    };
}

/**
 * Resumes a large commit. Each chunk and its progress update are atomic, and
 * readers wait for the final revision before reading the changed records.
 */
async function finishWrite(
    ownerId: string,
    revision: number,
    writeId: string,
): Promise<boolean> {
    let conflicts = 0;
    while (conflicts < 6) {
        const version = await getItem<VersionRecord>(
            tables.sync,
            versionKey(ownerId),
        );
        if (!version) throw new Error("Workspace write metadata is missing.");
        if (version.revision > revision) return true;
        const job = version.pending_write;
        if (job?.id !== writeId) return false;

        const key = chunkKey(ownerId, writeId, job.next);
        const chunk = await getItem<WriteChunk>(tables.sync, key);
        if (!chunk) {
            const current = await getItem<VersionRecord>(
                tables.sync,
                versionKey(ownerId),
            );
            if (
                current?.pending_write?.id === writeId &&
                current.pending_write.next === job.next
            ) {
                throw new Error(
                    "A staged workspace write is missing its next chunk.",
                );
            }
            conflicts++;
            continue;
        }

        const last = job.next === job.chunks - 1;
        const finalWrites = last
            ? [
                  advanceWrite(ownerId, job, { revision: revision + 1 }),
                  cursorWrite(ownerId, job.deviceId, job.cursor),
              ]
            : [
                  advanceWrite(ownerId, job, {
                      revision,
                      pending_write: { ...job, next: job.next + 1 },
                  }),
              ];

        try {
            await db.send(
                new TransactWriteCommand({
                    TransactItems: [
                        ...chunk.changes,
                        { Delete: { TableName: tables.sync, Key: key } },
                        ...finalWrites,
                    ],
                }),
            );
            if (last) return true;
            conflicts = 0;
        } catch (error) {
            if (!transactionConflicted(error)) throw error;
            conflicts++;
            await setTimeout(10 * conflicts);
        }
    }
    return false;
}

/** Reads a device's cursor at the current committed revision. */
export async function readCheckpoint(
    ownerId: string,
    deviceId: string,
): Promise<SyncCheckpoint | null> {
    try {
        const { Responses } = await db.send(
            new TransactGetCommand({
                TransactItems: [
                    versionKey(ownerId),
                    cursorKey(ownerId, deviceId),
                ].map((Key) => ({
                    Get: { TableName: tables.sync, Key },
                })),
            }),
        );
        const version = Responses?.[0]?.Item as VersionRecord | undefined;
        const cursor = Responses?.[1]?.Item as DeviceCursor | undefined;
        const revision = version?.revision ?? 0;
        if (version?.pending_write) {
            await finishWrite(ownerId, revision, version.pending_write.id);
            return null;
        }

        return {
            revision,
            cursor: cursor ?? { acceptedThrough: 0, rejected: [] },
        };
    } catch (error) {
        if (transactionConflicted(error)) return null;
        throw error;
    }
}

/** Reads the workspace and checks it still belongs to the requested revision. */
export async function readWorkspace(
    ownerId: string,
    revision: number,
): Promise<AppState | null> {
    const [rows, account] = await Promise.all([
        readEntityRows(ownerId),
        getItem<Account>(tables.users, { id: ownerId }),
    ]);
    const latest = await getItem<VersionRecord>(
        tables.sync,
        versionKey(ownerId),
    );
    return !account ||
        latest?.pending_write ||
        (latest?.revision ?? 0) !== revision
        ? null
        : { ...rows, profile: publicProfile(account) };
}

/** Packs staged actions below the transaction and DynamoDB item size limits. */
function splitWrites(changes: EntityWrite[]): EntityWrite[][] {
    const chunks: EntityWrite[][] = [];
    let current: EntityWrite[] = [];
    let bytes = 0;
    for (const change of changes) {
        const size = Buffer.byteLength(JSON.stringify(change));
        if (
            current.length &&
            (current.length === writeChunkSize ||
                bytes + size > maxWriteChunkBytes)
        ) {
            chunks.push(current);
            current = [];
            bytes = 0;
        }
        current.push(change);
        bytes += size;
    }
    if (current.length) chunks.push(current);
    return chunks;
}

/** Stores large row changes in resumable chunks before claiming the workspace. */
async function stageWrite(
    commit: WorkspaceCommit,
    changes: EntityWrite[],
): Promise<boolean> {
    const { ownerId, deviceId, cursor, expectedRevision } = commit;
    const chunks = splitWrites(changes);
    const job: PendingWrite = {
        id: randomUUID(),
        next: 0,
        chunks: chunks.length,
        deviceId,
        cursor,
    };
    const keys = [];
    for (const [index, chunk] of chunks.entries()) {
        const key = chunkKey(ownerId, job.id, index);
        await db.send(
            new PutCommand({
                TableName: tables.sync,
                Item: {
                    ...key,
                    changes: chunk,
                },
            }),
        );
        keys.push(key);
    }

    try {
        await db.send(
            new TransactWriteCommand({
                TransactItems: [
                    versionWrite(ownerId, expectedRevision, {
                        revision: expectedRevision,
                        pending_write: job,
                    }),
                ],
            }),
        );
    } catch (error) {
        if (!transactionConflicted(error)) throw error;
        await Promise.all(
            keys.map((Key) =>
                db.send(
                    new DeleteCommand({
                        TableName: tables.sync,
                        Key,
                    }),
                ),
            ),
        ).catch((cleanupError: unknown) =>
            console.error(
                "Could not remove an unused staged write.",
                cleanupError,
            ),
        );
        return false;
    }
    return finishWrite(ownerId, expectedRevision, job.id);
}

/** Commits only the rows affected by the batch and advances the sync cursor. */
export async function commitWorkspace(
    commit: WorkspaceCommit,
): Promise<boolean> {
    const { ownerId, deviceId, cursor, expectedRevision, before, after } =
        commit;
    const rows = workspaceChanges(before, after);
    const events = [...syncEvents(before, after, rows)];
    const writes = entityWrites(ownerId, rows);
    if (
        profileGoalFields.some(
            (field) =>
                (before.profile[field] ?? 0) !== (after.profile[field] ?? 0),
        )
    ) {
        events.push({ collection: "profile" });
        const goals = profileGoalFields.flatMap((field, index) => {
            const value = after.profile[field];
            return value === undefined
                ? []
                : [
                      {
                          field,
                          name: `#goal${index}`,
                          param: `:goal${index}`,
                          value,
                      },
                  ];
        });
        // The final staged transaction publishes the revision and goals together.
        writes.push({
            Update: {
                TableName: tables.users,
                Key: { id: ownerId },
                UpdateExpression: `SET ${goals
                    .map(({ name, param }) => `${name} = ${param}`)
                    .join(", ")} REMOVE nutrient_goals`,
                ConditionExpression: "attribute_exists(id)",
                ExpressionAttributeNames: Object.fromEntries(
                    goals.map(({ name, field }) => [name, field]),
                ),
                ExpressionAttributeValues: Object.fromEntries(
                    goals.map(({ param, value }) => [param, value]),
                ),
            },
        });
    }
    const changes = [
        ...journalWrites(ownerId, expectedRevision + 1, events),
        ...writes,
    ];
    if (changes.length + 2 > transactionLimit)
        return stageWrite(commit, changes);

    try {
        await db.send(
            new TransactWriteCommand({
                TransactItems: [
                    ...changes,
                    versionWrite(ownerId, expectedRevision, {
                        revision: expectedRevision + 1,
                    }),
                    cursorWrite(ownerId, deviceId, cursor),
                ],
            }),
        );
        return true;
    } catch (error) {
        if (transactionConflicted(error)) return false;
        throw error;
    }
}
