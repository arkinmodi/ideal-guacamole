import { syncBatchSize } from "../shared/api.ts";
import type { ApiRoutes, SyncPullInput, SyncResult } from "../shared/api.ts";
import { applyMealChanges, applyWorkspaceChanges } from "../shared/changes.ts";
import {
    combineMealUsage,
    countMealUsage,
    mealInRange,
} from "../shared/meals.ts";
import type { MealRange } from "../shared/meals.ts";
import { applyChange, operationSchema } from "../shared/model.ts";
import type { OperationInput } from "../shared/model.ts";
import { applyMealPatch, replayMealChanges } from "./meal-cache.ts";
import type { LoadedMealRange } from "./meal-cache.ts";
import {
    observeSnapshots,
    readSyncState,
    trimMealCache,
    updateSnapshot,
} from "./workspace-db.ts";
import type {
    WorkspaceMetadata,
    WorkspaceSnapshot,
    WorkspaceStore,
} from "./workspace-schema.ts";

export { openStore } from "./workspace-db.ts";
export type { WorkspaceStore } from "./workspace-schema.ts";
export type WorkspaceData = WorkspaceSnapshot;
export type SyncRanges = Pick<SyncPullInput, "recentMeals" | "selectedRange">;

export interface PullOutcome {
    pending: number;
    history: LoadedMealRange | null;
    retry: boolean;
}

/** Saves an operation locally and reports whether it was committed. */
export type CommitChange = (
    change: OperationInput,
    success: string,
) => Promise<boolean>;

/** An API failure with the HTTP status available to the caller. */
export class ApiError extends Error {
    readonly status: number;

    /** Creates an API error from the client-facing message and HTTP status. */
    constructor(message: string, status: number) {
        super(message);
        this.status = status;
    }
}

/** Replays the outbox on a copy of the confirmed rows to build the visible view. */
function projectWorkspace(
    snapshot: WorkspaceSnapshot,
    history: LoadedMealRange | null = null,
): WorkspaceData {
    const local = structuredClone(snapshot);
    const ranges = local.mealCoverage ? [local.mealCoverage] : [];
    if (history) {
        const localIds = new Set(local.state.meals.map(({ id }) => id));
        local.state.meals.push(
            ...structuredClone(history.meals).filter(
                (meal) => !localIds.has(meal.id),
            ),
        );
        ranges.push(history.range);
    }
    const pending = local.pending.filter(
        ({ sequence }) => sequence > (local.projectedThrough ?? 0),
    );
    local.mealUsage = replayMealChanges(
        local.state,
        pending,
        local.mealUsage,
        ranges,
    );
    return local;
}

/** Observes committed records and projects the current offline edits for the UI. */
export function observeWorkspace(
    store: WorkspaceStore,
    next: (data: WorkspaceData) => void,
    error: (value: unknown) => void,
) {
    return observeSnapshots(
        store,
        (snapshot) => next(projectWorkspace(snapshot)),
        error,
    );
}

/** Prunes older confirmed meal rows without changing pending edits. */
export async function pruneMealCache(store: WorkspaceStore, recent: MealRange) {
    await updateSnapshot(store, (snapshot) => trimMealCache(snapshot, recent));
}
/**
 * Sends a JSON POST to an API route and returns its typed response.
 *
 * @param route - API route name without the `/api/` prefix.
 * @param input - Request body for that route.
 * @param signal - Optional signal for canceling the request.
 * @throws {@link ApiError} if the server returns an unsuccessful response.
 */
export async function post<Route extends keyof ApiRoutes>(
    route: Route,
    input: ApiRoutes[Route]["input"],
    signal?: AbortSignal,
): Promise<ApiRoutes[Route]["output"]> {
    const response = await fetch(`/api/${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
        cache: "no-store",
        signal,
    });
    const data: unknown = await response.json().catch(() => null);
    if (!response.ok) {
        const message =
            data &&
            typeof data === "object" &&
            "error" in data &&
            typeof data.error === "string"
                ? data.error
                : "Cannot reach the local API.";
        throw new ApiError(message, response.status);
    }
    return data as ApiRoutes[Route]["output"];
}

/**
 * Validates an edit and stores it in the account outbox. Demo edits go
 * directly to the local entity collections.
 *
 * @param store - Browser workspace to update.
 * @param input - Operation submitted by the UI.
 * @param cache - The older range being viewed, or `null` for demo mode.
 */
export async function saveChange(
    store: WorkspaceStore,
    input: OperationInput,
    cache: { history: LoadedMealRange | null } | null,
) {
    const result = operationSchema.safeParse(input);
    if (!result.success) {
        const issue = result.error.issues[0];
        throw new Error(
            `Check ${issue.path.join(" ").replaceAll("_", " ")}. ${issue.message}`,
        );
    }
    const change = result.data;
    await updateSnapshot(store, (local) => {
        if (cache) {
            const view = projectWorkspace(local, cache.history);
            const mealPatch = applyMealPatch(view.state, change);
            const sequence =
                (local.pending.at(-1)?.sequence ?? local.confirmedThrough) + 1;
            local.pending.push({ sequence, change, mealPatch });
        } else {
            applyChange(local.state, change, true);
            local.mealUsage = countMealUsage(local.state.meals);
        }
        return true;
    });
}

/** Compares the dates covered by two cached views. */
function sameRange(left: MealRange | null, right: MealRange | null): boolean {
    return left?.start === right?.start && left?.end === right?.end;
}

/** Seeds an older range or applies its changes to the copy held in memory. */
export function updateHistory(
    reply: SyncResult,
    range: MealRange | undefined,
    previous: LoadedMealRange | null,
): LoadedMealRange | null {
    if (!range) return null;
    const meals =
        reply.selectedMeals ??
        (reply.mode === "delta" && previous && reply.selectedChanges
            ? applyMealChanges(previous.meals, reply.selectedChanges)
            : null);
    return meals
        ? { range, meals, through: reply.through, revision: reply.revision }
        : null;
}

/** Sends the oldest queued commands, which stay queued until a pull confirms them. */
export async function sendCommands(
    store: WorkspaceStore,
    ownerId: string,
    signal: AbortSignal,
) {
    const current = await readSyncState(store);
    signal.throwIfAborted();
    if (!current.pending.length) return;
    await post(
        "sync/commands",
        {
            ownerId,
            deviceId: current.deviceId,
            confirmedThrough: current.confirmedThrough,
            changes: current.pending
                .slice(0, syncBatchSize)
                .map(({ sequence, change }) => ({ sequence, change })),
        },
        signal,
    );
}

/** Checks whether the pull needs to update the durable workspace or outbox. */
export function hasWorkspaceUpdates(
    current: Pick<
        WorkspaceMetadata,
        "revision" | "confirmedThrough" | "mealCoverage"
    >,
    recent: MealRange,
    reply: SyncResult,
): boolean {
    return (
        reply.mode === "snapshot" ||
        reply.revision !== current.revision ||
        reply.through !== current.confirmedThrough ||
        !sameRange(current.mealCoverage, recent) ||
        reply.changes.length > 0 ||
        reply.mealUsageChanges.length > 0 ||
        reply.rejected.length > 0
    );
}

/** Commits a replicated batch and its acknowledgment as one visible workspace update. */
export async function applySyncBatch(
    store: WorkspaceStore,
    recent: MealRange,
    priorCoverage: MealRange | null,
    reply: SyncResult,
    nextHistory: LoadedMealRange | null,
    signal: AbortSignal,
): Promise<PullOutcome> {
    let applied = false;
    const saved = await updateSnapshot(store, (local) => {
        signal.throwIfAborted();
        if (
            reply.revision < local.revision ||
            reply.through < local.confirmedThrough
        )
            return false;

        if (reply.mode === "snapshot") {
            local.state = structuredClone(reply.state);
            local.mealUsage = reply.mealUsage;
        } else {
            if (
                local.projectedThrough !== null ||
                local.revision !== reply.sinceRevision ||
                !sameRange(priorCoverage, local.mealCoverage)
            )
                return false;
            local.state = applyWorkspaceChanges(local.state, reply.changes);
            local.mealUsage = combineMealUsage([
                ...local.mealUsage,
                ...reply.mealUsageChanges,
            ]);
        }

        local.pending = local.pending.filter(
            ({ sequence }) => sequence > reply.through,
        );
        local.notices.push(
            ...reply.rejected.filter(
                ({ sequence }) => sequence > local.confirmedThrough,
            ),
        );
        local.confirmedThrough = reply.through;
        local.revision = reply.revision;
        local.projectedThrough = null;
        local.mealCoverage = recent;
        local.state.meals = local.state.meals.filter((meal) =>
            mealInRange(meal, recent),
        );
        if (local.pending.length) {
            // Refresh before-images for edits to meals outside the durable cache.
            local.pending = projectWorkspace(local, nextHistory).pending;
        }
        applied = true;
        return true;
    });
    return {
        pending: saved.pending.length,
        history: applied ? nextHistory : null,
        retry: !applied,
    };
}

/** Clears the conflict notices stored for the workspace. */
export async function dismissNotices(store: WorkspaceStore) {
    await updateSnapshot(store, (local) => {
        local.notices = [];
        return true;
    });
}
