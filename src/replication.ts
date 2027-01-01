import { createRxDatabase } from "rxdb/plugins/core";
import type { RxCollection, RxJsonSchema } from "rxdb/plugins/core";
import { replicateRxCollection } from "rxdb/plugins/replication";
import { getRxStorageMemory } from "rxdb/plugins/storage-memory";
import { offlineMealRangeSchema } from "../shared/api.ts";
import type { SyncResult } from "../shared/api.ts";
import type { MealRange } from "../shared/meals.ts";
import type { LoadedMealRange } from "./meal-cache.ts";
import {
    applySyncBatch,
    hasWorkspaceUpdates,
    post,
    updateHistory,
} from "./store.ts";
import type { PullOutcome, SyncRanges, WorkspaceStore } from "./store.ts";
import { readSyncState } from "./workspace-db.ts";

interface PullBatch {
    id: "latest";
    delivery: number;
    reply: SyncResult;
    priorCoverage: MealRange | null;
    pending: number;
    workspaceUpdates: boolean;
}

interface PullCheckpoint {
    delivery: number;
}

const batchSchema: RxJsonSchema<PullBatch> = {
    version: 0,
    primaryKey: "id",
    type: "object",
    properties: {
        id: { type: "string", maxLength: 6 },
        delivery: { type: "integer" },
        reply: { type: "object" },
        priorCoverage: { type: ["object", "null"] },
        pending: { type: "integer" },
        workspaceUpdates: { type: "boolean" },
    },
    required: [
        "id",
        "delivery",
        "reply",
        "priorCoverage",
        "pending",
        "workspaceUpdates",
    ],
};

/**
 * Opens a tab-local RxDB inbox for a single account and meal view. Batches are
 * temporary so older meals stay in memory and a reload can resume from
 * the last revision fully applied to IndexedDB.
 */
export async function openPullReplication(
    store: WorkspaceStore,
    ownerId: string,
    ranges: SyncRanges,
    signal: AbortSignal,
) {
    const inbox = await createRxDatabase<{ batches: RxCollection<PullBatch> }>({
        name: `guacamole_pull_${crypto.randomUUID().replaceAll("-", "")}`,
        storage: getRxStorageMemory(),
        multiInstance: false,
    });
    try {
        await inbox.addCollections({ batches: { schema: batchSchema } });
        signal.throwIfAborted();
    } catch (error) {
        await inbox.remove();
        throw error;
    }

    /** Runs one pull-only cycle and waits for its delivered batch to be applied. */
    async function pull(history: LoadedMealRange | null) {
        signal.throwIfAborted();
        let outcome: PullOutcome | undefined;
        let username: string | undefined;
        let failure: { value: unknown } | undefined;
        let applying: Promise<void> | undefined;
        const replication = replicateRxCollection<PullBatch, PullCheckpoint>({
            collection: inbox.batches,
            replicationIdentifier: "workspace-pull",
            autoStart: false,
            live: false,
            waitForLeadership: false,
            pull: {
                // The server returns one coherent batch. A short batch ends the cycle.
                batchSize: 2,
                /** Fetches updates starting at the last revision applied to IndexedDB. */
                async handler(checkpoint) {
                    const unchanged = {
                        documents: [],
                        checkpoint: checkpoint ?? { delivery: 0 },
                    };
                    try {
                        // This cursor advances only after the journal has applied all rows.
                        const current = await readSyncState(store);
                        signal.throwIfAborted();
                        const coverage = offlineMealRangeSchema.safeParse(
                            current.mealCoverage,
                        );
                        // Rebuild the snapshot if the cached date range is missing or invalid.
                        const known =
                            coverage.success &&
                            current.revision >= 0 &&
                            current.projectedThrough === null;
                        const reply = await post(
                            "sync/pull",
                            {
                                ownerId,
                                ...ranges,
                                deviceId: current.deviceId,
                                confirmedThrough: current.confirmedThrough,
                                sinceRevision: known
                                    ? current.revision
                                    : undefined,
                                coveredRecentMeals: known
                                    ? coverage.data
                                    : undefined,
                                selectedSinceRevision: history?.revision,
                            },
                            signal,
                        );
                        username = reply.username;
                        const workspaceUpdates = hasWorkspaceUpdates(
                            current,
                            ranges.recentMeals,
                            reply,
                        );
                        const historyUpdates =
                            ranges.selectedRange &&
                            (reply.revision !== history?.revision ||
                                reply.selectedMeals !== undefined);
                        if (!workspaceUpdates && !historyUpdates) {
                            outcome = {
                                pending: current.pending.length,
                                history,
                                retry: false,
                            };
                            return unchanged;
                        }

                        // Change the inbox version even when retrying the same server
                        // revision after an interrupted application.
                        const delivery = (checkpoint?.delivery ?? 0) + 1;
                        return {
                            checkpoint: { delivery },
                            documents: [
                                {
                                    id: "latest",
                                    _deleted: false,
                                    delivery,
                                    reply,
                                    priorCoverage: current.mealCoverage,
                                    pending: current.pending.length,
                                    workspaceUpdates,
                                },
                            ],
                        };
                    } catch (value) {
                        // The next app refresh retries with the durable workspace cursor.
                        failure = { value };
                        return unchanged;
                    }
                },
            },
        });
        const received = replication.received$.subscribe((batch) => {
            const nextHistory = updateHistory(
                batch.reply,
                ranges.selectedRange,
                history,
            );
            if (!batch.workspaceUpdates) {
                outcome = {
                    pending: batch.pending,
                    history: nextHistory,
                    retry: false,
                };
                return;
            }
            applying = applySyncBatch(
                store,
                ranges.recentMeals,
                batch.priorCoverage,
                batch.reply,
                nextHistory,
                signal,
            ).then(
                (result) => {
                    outcome = result;
                },
                (value: unknown) => {
                    failure = { value };
                },
            );
        });
        const errors = replication.error$.subscribe((value) => {
            failure = { value };
            void replication.cancel();
        });
        try {
            await replication.start();
            await applying;
            signal.throwIfAborted();
            if (failure) throw failure.value;
            if (!outcome)
                throw new Error("The pull did not deliver a sync result.");
            return { ...outcome, username };
        } finally {
            received.unsubscribe();
            errors.unsubscribe();
            await replication.cancel();
        }
    }

    return {
        pull,
        /** Releases this view's temporary inbox and replication checkpoints. */
        close: () => inbox.remove(),
    };
}
