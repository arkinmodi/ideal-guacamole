import {
    createRxDatabase,
    deepEqual,
    getDefaultRevision,
    getDefaultRxDocumentMeta,
} from "rxdb/plugins/core";
import type {
    BulkWriteRow,
    RxCollection,
    RxDocumentData,
} from "rxdb/plugins/core";
import { getRxStorageDexie } from "rxdb/plugins/storage-dexie";
import { catchError, EMPTY, from, switchMap } from "rxjs";
import { offlineMealRangeSchema } from "../shared/api.ts";
import { ingredientId } from "../shared/changes.ts";
import { dateFromDayStart, withConsumedDate } from "../shared/meal-date.ts";
import { countMealUsage, mealInRange } from "../shared/meals.ts";
import type { MealRange, MealUsage } from "../shared/meals.ts";
import { emptyState } from "../shared/model.ts";
import type { AppState, Profile } from "../shared/model.ts";
import { localDate, recentMealRange } from "./dates.ts";
import { createDemo } from "./demo.ts";
import { addWorkspaceCollections } from "./workspace-schema.ts";
import type {
    CollectionWrites,
    LocalCommit,
    SyncDocument,
    WorkspaceDocuments,
    WorkspaceMetadata,
    WorkspaceSnapshot,
    WorkspaceStore,
} from "./workspace-schema.ts";

type LegacyWorkspace = Omit<
    WorkspaceSnapshot,
    "mealUsage" | "mealCoverage" | "projectedThrough"
> & {
    mealUsage?: MealUsage[];
    mealCoverage?: MealRange | null;
    confirmed?: { state: AppState; mealUsage: MealUsage[] };
};
type Collections = WorkspaceStore["collections"];
type RowsByCollection = {
    [Name in keyof WorkspaceDocuments]: WorkspaceDocuments[Name][];
};

let activeStore: WorkspaceStore | null = null;
let openQueue = Promise.resolve();

/** Serializes workspace commits, recovery, and reads across tabs on this origin. */
function locked<T>(store: WorkspaceStore, task: () => Promise<T>): Promise<T> {
    return navigator.locks.request(`guacamole:workspace:${store.name}`, task);
}

/** Removes RxDB storage metadata from a domain record. */
function rowData<Row>(document: RxDocumentData<Row>): Row {
    const { _rev, _meta, _deleted, _attachments, ...row } = document;
    return row as Row;
}

/** Reads the latest stored rows even if a cross-tab notification is pending. */
async function documents<Row>(collection: RxCollection<Row>): Promise<Row[]> {
    const result = await collection.storageInstance.query(
        collection.find().getPreparedQuery(),
    );
    return result.documents.map((document) => rowData(document));
}

/** Converts a workspace into the independent records stored in each collection. */
function documentRows(snapshot: WorkspaceSnapshot): RowsByCollection {
    return {
        profiles: [snapshot.state.profile],
        foodhistories: snapshot.state.histories,
        foods: snapshot.state.foods,
        recipes: snapshot.state.recipes,
        recipeingredients: snapshot.state.ingredients.map((row) => ({
            ...row,
            id: ingredientId(row),
        })),
        meals: snapshot.state.meals,
        mealusage: snapshot.mealUsage.map((row) => ({
            ...row,
            id: `${row.foodId}#${row.recipeId ?? ""}`,
        })),
        outbox: snapshot.pending.map(({ sequence, change, mealPatch }) => ({
            id: String(sequence),
            sequence,
            change,
            ...(mealPatch ? { mealPatch } : {}),
        })),
    };
}

/** Finds inserted, replaced, or removed documents without rewriting unchanged rows. */
function diffRows<Row extends { id: string }>(
    before: Row[] = [],
    after: Row[],
) {
    const previous = new Map(before.map((row) => [row.id, row]));
    const put = after.filter((row) => {
        const old = previous.get(row.id);
        previous.delete(row.id);
        return !deepEqual(old, row);
    });
    return { put, remove: [...previous.keys()] };
}

/** Plans a commit from the changed rows and the next sync checkpoint. */
function planCommit(
    before: WorkspaceSnapshot | null,
    after: WorkspaceSnapshot,
): LocalCommit {
    const previous = before ? documentRows(before) : undefined;
    const next = documentRows(after);
    const {
        state: _state,
        mealUsage: _usage,
        pending: _pending,
        ...metadata
    } = after;
    return {
        metadata,
        writes: {
            profiles: diffRows(previous?.profiles, next.profiles),
            foodhistories: diffRows(
                previous?.foodhistories,
                next.foodhistories,
            ),
            foods: diffRows(previous?.foods, next.foods),
            recipes: diffRows(previous?.recipes, next.recipes),
            recipeingredients: diffRows(
                previous?.recipeingredients,
                next.recipeingredients,
            ),
            meals: diffRows(previous?.meals, next.meals),
            mealusage: diffRows(previous?.mealusage, next.mealusage),
            outbox: diffRows(previous?.outbox, next.outbox),
        },
    };
}

/** Applies replacements and deletions against current storage revisions. */
async function writeRows<Row extends { id: string }>(
    collection: RxCollection<Row>,
    writes: { put: Row[]; remove: string[] },
) {
    const ids = [...writes.put.map(({ id }) => id), ...writes.remove];
    if (!ids.length) return;
    const existing = await collection.storageInstance.findDocumentsById(
        ids,
        true,
    );
    const previous = new Map(
        existing.map((document) => [document.id, document]),
    );
    const operations: BulkWriteRow<Row>[] = writes.put.map((row) => ({
        previous: previous.get(row.id),
        document: {
            ...row,
            _deleted: false,
            _attachments: {},
            _meta: getDefaultRxDocumentMeta(),
            _rev: getDefaultRevision(),
        },
    }));
    for (const id of writes.remove) {
        const stored = previous.get(id);
        if (stored && !stored._deleted) {
            operations.push({
                previous: stored,
                document: { ...stored, _deleted: true },
            });
        }
    }
    if (!operations.length) return;
    const result = await collection.storageInstance.bulkWrite(
        operations,
        "guacamole-workspace-commit",
    );
    if (result.error.length)
        throw new Error(
            `Could not update ${collection.name} in browser storage.`,
        );
}

/** Finishes the recorded commit before publishing the next sync checkpoint. */
async function finishCommit(collections: Collections, commit: LocalCommit) {
    const writes: CollectionWrites = commit.writes;
    const results = await Promise.allSettled([
        writeRows(collections.profiles, writes.profiles),
        writeRows(collections.foodhistories, writes.foodhistories),
        writeRows(collections.foods, writes.foods),
        writeRows(collections.recipes, writes.recipes),
        writeRows(collections.recipeingredients, writes.recipeingredients),
        writeRows(collections.meals, writes.meals),
        writeRows(collections.mealusage, writes.mealusage),
        writeRows(collections.outbox, writes.outbox),
    ]);
    const failed = results.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
    if (commit.legacyRevision) {
        const legacy = await collections.workspace.findOne("data").exec();
        if (legacy?.payload && legacy.revision === commit.legacyRevision) {
            await legacy
                .patch({ payload: "" })
                .catch((error: unknown) =>
                    console.warn(
                        "Could not clear the migrated workspace document.",
                        error,
                    ),
                );
        }
    }
    const document: SyncDocument = {
        id: "sync",
        metadata: commit.metadata,
        commit: null,
    };
    await writeRows(collections.syncstate, { put: [document], remove: [] });
    return document;
}

/** Reads the newest checkpoint from the storage used by all tabs. */
async function storedSyncDocument(store: WorkspaceStore) {
    const [document] =
        await store.collections.syncstate.storageInstance.findDocumentsById(
            ["sync"],
            false,
        );
    return document && rowData(document);
}

/** Recovers an interrupted commit before exposing the workspace to a caller. */
async function syncDocument(store: WorkspaceStore) {
    const document = await storedSyncDocument(store);
    if (!document) throw new Error("The browser workspace is not initialized.");
    return document.commit
        ? finishCommit(store.collections, document.commit)
        : document;
}

/** Assembles the durable workspace from the normalized collections. */
async function readRecords(
    collections: Collections,
    metadata: WorkspaceMetadata,
): Promise<WorkspaceSnapshot> {
    const {
        profiles,
        foodhistories,
        foods,
        recipes,
        recipeingredients,
        meals,
        mealusage,
    } = collections;
    const [
        profileRows,
        histories,
        foodRows,
        recipeRows,
        ingredients,
        mealRows,
        usage,
        pending,
    ] = await Promise.all([
        documents(profiles),
        documents(foodhistories),
        documents(foods),
        documents(recipes),
        documents(recipeingredients),
        documents(meals),
        documents(mealusage),
        readOutbox(collections),
    ]);

    const [profile] = profileRows;
    if (!profile) throw new Error("The browser workspace profile is missing.");
    return {
        ...metadata,
        state: {
            profile,
            histories,
            foods: foodRows,
            recipes: recipeRows,
            ingredients: ingredients.map(({ id: _id, ...row }) => row),
            meals: mealRows,
        },
        mealUsage: usage.map(({ id: _id, ...row }) => row),
        pending,
    };
}

/** Loads queued operations in the order they were saved. */
async function readOutbox(collections: Collections) {
    const pending = await documents(collections.outbox);
    return pending
        .sort((a, b) => a.sequence - b.sequence)
        .map(({ id: _id, ...row }) => row);
}

/** Loads the checkpoint and outbox without reading the domain collections. */
export async function readSyncState(store: WorkspaceStore) {
    return locked(store, async () => {
        const document = await syncDocument(store);
        if (!document.metadata)
            throw new Error("The browser workspace is not initialized.");
        return {
            ...document.metadata,
            pending: await readOutbox(store.collections),
        };
    });
}

/** Reads a consistent copy of the durable workspace. */
export async function readSnapshot(
    store: WorkspaceStore,
): Promise<WorkspaceSnapshot> {
    return locked(store, async () => {
        const document = await syncDocument(store);
        if (!document.metadata)
            throw new Error("The browser workspace is not initialized.");
        return readRecords(store.collections, document.metadata);
    });
}

/** Observes committed workspaces and recovers pending writes if a tab closed. */
export function observeSnapshots(
    store: WorkspaceStore,
    next: (snapshot: WorkspaceSnapshot) => void,
    error: (value: unknown) => void,
) {
    return store.collections.syncstate
        .findOne("sync")
        .$.pipe(
            switchMap(() =>
                from(readSnapshot(store)).pipe(
                    catchError((value: unknown) => {
                        error(value);
                        return EMPTY;
                    }),
                ),
            ),
        )
        .subscribe({ next, error });
}

/** Prunes stored meals and intersects the coverage with the active offline range. */
export function trimMealCache(
    snapshot: WorkspaceSnapshot,
    recent: MealRange,
): boolean {
    const oldLength = snapshot.state.meals.length;
    snapshot.state.meals = snapshot.state.meals.filter((meal) =>
        mealInRange(meal, recent),
    );
    const coverage = snapshot.mealCoverage;
    if (coverage && !offlineMealRangeSchema.safeParse(coverage).success) {
        snapshot.mealCoverage = null;
    } else if (coverage) {
        const start =
            coverage.start > recent.start ? coverage.start : recent.start;
        const end = coverage.end < recent.end ? coverage.end : recent.end;
        snapshot.mealCoverage = start < end ? { start, end } : null;
    }
    return (
        oldLength !== snapshot.state.meals.length ||
        coverage?.start !== snapshot.mealCoverage?.start ||
        coverage?.end !== snapshot.mealCoverage?.end
    );
}

/** Records a recoverable write and publishes its checkpoint after all rows are saved. */
export async function updateSnapshot(
    store: WorkspaceStore,
    mutate: (snapshot: WorkspaceSnapshot) => boolean,
): Promise<WorkspaceSnapshot> {
    return locked(store, async () => {
        const document = await syncDocument(store);
        if (!document.metadata)
            throw new Error("The browser workspace is not initialized.");
        const before = await readRecords(store.collections, document.metadata);
        const after = structuredClone(before);
        if (!mutate(after)) return before;

        const commit = planCommit(before, after);
        if (
            Object.values(commit.writes).some(
                ({ put, remove }) => put.length || remove.length,
            )
        ) {
            await writeRows(store.collections.syncstate, {
                put: [{ ...document, commit }],
                remove: [],
            });
            await finishCommit(store.collections, commit);
        } else if (!deepEqual(document.metadata, commit.metadata)) {
            await writeRows(store.collections.syncstate, {
                put: [{ ...document, metadata: commit.metadata }],
                remove: [],
            });
        }
        return after;
    });
}

/** Upgrades cached dates and pending edits while keeping their IDs and sequences. */
function migrateMealDates(snapshot: WorkspaceSnapshot): WorkspaceSnapshot {
    const { mealCoverage, pending, state } = snapshot;
    return {
        ...snapshot,
        calendarMealDates: true,
        mealCoverage: mealCoverage && {
            start: dateFromDayStart(mealCoverage.start),
            end: dateFromDayStart(mealCoverage.end),
        },
        state: { ...state, meals: state.meals.map(withConsumedDate) },
        pending: pending.map((entry) => {
            const { change, mealPatch } = entry;
            return {
                ...entry,
                change:
                    "consumed_on" in change ? withConsumedDate(change) : change,
                ...(mealPatch && {
                    mealPatch: {
                        before: mealPatch.before.map(withConsumedDate),
                        after: mealPatch.after.map(withConsumedDate),
                    },
                }),
            };
        }),
    };
}

/** Converts an earlier single-document workspace without losing its outbox. */
function migrateLegacy(payload: string): WorkspaceSnapshot {
    const legacy = JSON.parse(payload) as LegacyWorkspace;
    const { state, mealUsage, mealCoverage, confirmed, ...metadata } = legacy;
    return {
        ...metadata,
        state: confirmed?.state ?? state,
        mealUsage:
            confirmed?.mealUsage ?? mealUsage ?? countMealUsage(state.meals),
        mealCoverage:
            mealCoverage === undefined
                ? legacy.revision >= 0
                    ? recentMealRange(localDate())
                    : null
                : mealCoverage,
        projectedThrough: confirmed
            ? null
            : (legacy.pending.at(-1)?.sequence ?? null),
    };
}

/** Starts a fresh demo or account workspace. */
function initialWorkspace(profile: Profile | null): WorkspaceSnapshot {
    const state = profile ? emptyState(profile) : createDemo();
    return {
        state,
        deviceId: crypto.randomUUID(),
        revision: -1,
        confirmedThrough: 0,
        pending: [],
        notices: [],
        mealCoverage: null,
        calendarMealDates: true,
        mealUsage: countMealUsage(state.meals),
        projectedThrough: null,
    };
}

/** Seeds the collections, recovering any migration or importing the old workspace once. */
async function initializeWorkspace(
    store: WorkspaceStore,
    profile: Profile | null,
) {
    await locked(store, async () => {
        const { syncstate, workspace } = store.collections;
        const existing = await storedSyncDocument(store);
        if (existing) {
            const saved = existing.commit
                ? await finishCommit(store.collections, existing.commit)
                : existing;
            if (saved.metadata && !saved.metadata.calendarMealDates) {
                const before = await readRecords(
                    store.collections,
                    saved.metadata,
                );
                const commit = planCommit(before, migrateMealDates(before));
                await writeRows(syncstate, {
                    put: [{ ...saved, commit }],
                    remove: [],
                });
                await finishCommit(store.collections, commit);
            }
            return;
        }
        const legacy = await workspace.findOne("data").exec();
        const snapshot = legacy?.payload
            ? migrateMealDates(migrateLegacy(legacy.payload))
            : initialWorkspace(profile);
        if (profile) {
            trimMealCache(snapshot, recentMealRange(localDate()));
        }
        const commit = planCommit(null, snapshot);
        if (legacy?.payload) commit.legacyRevision = legacy.revision;
        await writeRows(syncstate, {
            put: [{ id: "sync", metadata: null, commit }],
            remove: [],
        });
        await finishCommit(store.collections, commit);
    });
}

/** Opens the separate RxDB database for an account or the local demo. */
export function openStore(profile: Profile | null): Promise<WorkspaceStore> {
    const name = `guacamole_${profile?.id.replaceAll("-", "") ?? "demo"}`;
    const open = openQueue.then(async () => {
        const previous = activeStore;
        if (previous?.name === name) return previous;
        if (previous) {
            await locked(previous, () => previous.close());
            activeStore = null;
        }

        const store = await createRxDatabase<Collections>({
            name,
            storage: getRxStorageDexie(),
        });
        try {
            await addWorkspaceCollections(store);
            await initializeWorkspace(store, profile);
            activeStore = store;
            return store;
        } catch (error) {
            await store.close();
            throw error;
        }
    });
    openQueue = open.then(
        () => undefined,
        () => undefined,
    );
    return open;
}
