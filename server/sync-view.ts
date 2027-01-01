import type { SyncPullInput, SyncResult } from "../shared/api.ts";
import type {
    MealChange,
    RevisionChanges,
    WorkspaceChange,
} from "../shared/changes.ts";
import { countMealUsage, mealInRange, sumMealUsage } from "../shared/meals.ts";
import type { MealRange, MealUsage } from "../shared/meals.ts";
import type { AppState } from "../shared/model.ts";
import { storage } from "./db.ts";

type View =
    | Omit<
          Extract<SyncResult, { mode: "snapshot" }>,
          "revision" | "through" | "rejected"
      >
    | Omit<
          Extract<SyncResult, { mode: "delta" }>,
          "revision" | "through" | "rejected"
      >;

/** Checks whether the browser already cached an entire requested meal range. */
function covers(coverage: MealRange | undefined, range: MealRange): boolean {
    return (
        !!coverage && coverage.start <= range.start && coverage.end >= range.end
    );
}

/** Keeps only the final replacement or deletion for each changed row. */
function finalChanges(revisions: RevisionChanges[]): WorkspaceChange[] {
    const final = new Map<string, WorkspaceChange>();
    for (const { events } of revisions) {
        for (const event of events) {
            if (
                event.collection !== "mealUsage" &&
                event.collection !== "profile"
            ) {
                final.set(`${event.collection}:${event.id}`, event);
            }
        }
    }
    return [...final.values()];
}

/** Limits a changed meal to a date window, removing it if it moved out. */
function inMealWindow(change: MealChange, range: MealRange): MealChange {
    if (!change.row || mealInRange(change.row, range)) return change;
    return { ...change, row: null };
}

/** Combines net updates to full-history meal totals since the client revision. */
function usageChanges(revisions: RevisionChanges[]): MealUsage[] {
    const adjustments = revisions.flatMap(({ events }) =>
        events.flatMap((event) =>
            event.collection === "mealUsage" ? [event.usage] : [],
        ),
    );
    return sumMealUsage(adjustments);
}

/** Produces committed changes or seeds any catalog or meal range the client lacks. */
export async function syncView(
    request: SyncPullInput,
    revision: number,
): Promise<View | null> {
    const {
        ownerId,
        sinceRevision,
        recentMeals,
        selectedRange,
        selectedSinceRevision,
        coveredRecentMeals,
    } = request;
    const revisions =
        sinceRevision === undefined
            ? null
            : await storage.readChanges(ownerId, sinceRevision, revision);
    // Snapshots carry the profile for both current and older clients.
    if (
        sinceRevision === undefined ||
        !revisions ||
        revisions.some(({ events }) =>
            events.some(({ collection }) => collection === "profile"),
        )
    ) {
        const workspace = await storage.readWorkspace(ownerId, revision);
        return (
            workspace && {
                mode: "snapshot",
                state: {
                    ...workspace,
                    meals: workspace.meals.filter((meal) =>
                        mealInRange(meal, recentMeals),
                    ),
                },
                selectedMeals: selectedRange
                    ? workspace.meals.filter((meal) =>
                          mealInRange(meal, selectedRange),
                      )
                    : undefined,
                mealUsage: countMealUsage(workspace.meals),
            }
        );
    }

    const selectedRevisions =
        selectedRange && selectedSinceRevision !== undefined
            ? selectedSinceRevision >= sinceRevision &&
              selectedSinceRevision <= revision
                ? revisions.filter(
                      (entry) => entry.revision > selectedSinceRevision,
                  )
                : await storage.readChanges(
                      ownerId,
                      selectedSinceRevision,
                      revision,
                  )
            : null;
    const openNewRange = !covers(coveredRecentMeals, recentMeals);
    const openSelectedRange = !!selectedRange && !selectedRevisions;
    const changes = finalChanges(revisions).map((change) =>
        change.collection === "meals"
            ? inMealWindow(change, recentMeals)
            : change,
    );
    let selectedMeals: AppState["meals"] | undefined;
    if (openNewRange || openSelectedRange) {
        const workspace = await storage.readWorkspace(ownerId, revision);
        if (!workspace) return null;
        if (openNewRange) {
            const included = new Set(
                changes
                    .filter(
                        (change) => change.collection === "meals" && change.row,
                    )
                    .map(({ id }) => id),
            );
            for (const meal of workspace.meals) {
                if (
                    !included.has(meal.id) &&
                    mealInRange(meal, recentMeals) &&
                    (!coveredRecentMeals ||
                        !mealInRange(meal, coveredRecentMeals))
                ) {
                    changes.push({
                        collection: "meals",
                        id: meal.id,
                        row: meal,
                    });
                }
            }
        }
        if (selectedRange && openSelectedRange) {
            selectedMeals = workspace.meals.filter((meal) =>
                mealInRange(meal, selectedRange),
            );
        }
    }

    return {
        mode: "delta",
        sinceRevision,
        changes,
        mealUsageChanges: usageChanges(revisions),
        selectedMeals,
        selectedChanges:
            selectedRange && selectedRevisions
                ? finalChanges(selectedRevisions)
                      .filter((change) => change.collection === "meals")
                      .map((change) => inMealWindow(change, selectedRange))
                : undefined,
    };
}
