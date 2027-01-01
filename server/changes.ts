import { isDeepStrictEqual } from "node:util";
import { ingredientId } from "../shared/changes.ts";
import type {
    SyncEvent,
    WorkspaceChange,
    WorkspaceRows,
} from "../shared/changes.ts";
import { countMealUsage, sumMealUsage } from "../shared/meals.ts";
import type { AppState } from "../shared/model.ts";

/** Captures changed rows and deletion IDs for one collection. */
function diffRows<Row, Name extends keyof WorkspaceRows>(
    collection: Name,
    before: Row[],
    after: Row[],
    identity: (row: Row) => string,
): { collection: Name; id: string; row: Row | null }[] {
    const previous = new Map(before.map((row) => [identity(row), row]));
    const changes = [];
    for (const row of after) {
        const id = identity(row);
        if (!isDeepStrictEqual(previous.get(id), row))
            changes.push({ collection, id, row });
        previous.delete(id);
    }
    for (const id of previous.keys())
        changes.push({ collection, id, row: null });
    return changes;
}

/** Produces the row changes for a commit using the domain's record identities. */
export function workspaceChanges(
    before: AppState,
    after: AppState,
): WorkspaceChange[] {
    /** Identifies a domain row within its collection. */
    const byId = ({ id }: { id: string }) => id;
    const changes: WorkspaceChange[] = [
        ...diffRows("histories", before.histories, after.histories, byId),
        ...diffRows("foods", before.foods, after.foods, byId),
        ...diffRows("recipes", before.recipes, after.recipes, byId),
        ...diffRows(
            "ingredients",
            before.ingredients,
            after.ingredients,
            ingredientId,
        ),
        ...diffRows("meals", before.meals, after.meals, byId),
    ];
    if (before.profile.calorie_goal !== after.profile.calorie_goal) {
        changes.push({
            collection: "profile",
            id: after.profile.id,
            row: { calorie_goal: after.profile.calorie_goal },
        });
    }
    return changes;
}

/** Records the row changes and any full-history count adjustments for the revision. */
export function syncEvents(
    before: WorkspaceRows,
    after: WorkspaceRows,
    changes: WorkspaceChange[],
): SyncEvent[] {
    if (!changes.some((change) => change.collection === "meals"))
        return changes;
    const adjustments = sumMealUsage([
        ...countMealUsage(before.meals).map((entry) => ({
            ...entry,
            count: -entry.count,
        })),
        ...countMealUsage(after.meals),
    ]);
    return [
        ...changes,
        ...adjustments.map((usage) => ({
            collection: "mealUsage" as const,
            usage,
        })),
    ];
}
