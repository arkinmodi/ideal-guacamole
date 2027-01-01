import type { SyncPullInput, SyncResult } from "../shared/api.ts";
import { withConsumedDate } from "../shared/meal-date.ts";
import type {
    MealChange,
    RevisionChanges,
    WorkspaceChange,
} from "../shared/changes.ts";
import { countMealUsage, mealInRange, sumMealUsage } from "../shared/meals.ts";
import type { MealRange, MealUsage } from "../shared/meals.ts";
import type { AppState, Profile } from "../shared/model.ts";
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
            if (event.collection !== "mealUsage") {
                final.set(`${event.collection}:${event.id}`, event);
            }
        }
    }
    return [...final.values()];
}

/** Limits a changed meal to a date window, removing it if it moved out. */
function inMealWindow(change: MealChange, range: MealRange): MealChange {
    if (!change.row) return change;
    return {
        ...change,
        row: mealInRange(change.row, range)
            ? withConsumedDate(change.row)
            : null,
    };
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

/** Reads the workspace at the requested revision for initial or newly opened ranges. */
async function readView(
    profile: Profile,
    revision: number,
): Promise<AppState | null> {
    const rows = await storage.readWorkspace(profile.id, revision);
    return (
        rows && { profile, ...rows, meals: rows.meals.map(withConsumedDate) }
    );
}

/** Produces committed changes or seeds any catalog or meal range the client lacks. */
export async function syncView(
    profile: Profile,
    request: SyncPullInput,
    revision: number,
): Promise<View | null> {
    const {
        sinceRevision,
        recentMeals,
        selectedRange,
        selectedSinceRevision,
        coveredRecentMeals,
    } = request;
    const revisions =
        sinceRevision === undefined
            ? null
            : await storage.readChanges(profile.id, sinceRevision, revision);
    if (sinceRevision === undefined || !revisions) {
        const workspace = await readView(profile, revision);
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
                      profile.id,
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
        const workspace = await readView(profile, revision);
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
