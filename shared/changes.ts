import type { MealUsage } from "./meals.ts";
import type { AppState } from "./model.ts";

export type WorkspaceRows = Omit<AppState, "profile">;
type Collection = keyof WorkspaceRows;

type WorkspaceRowChange = {
    [Name in Collection]: {
        collection: Name;
        id: string;
        row: WorkspaceRows[Name][number] | null;
    };
}[Collection];

export type WorkspaceChange =
    | WorkspaceRowChange
    | {
          collection: "profile";
          id: string;
          row: Pick<AppState["profile"], "calorie_goal">;
      };

export type MealChange = Extract<WorkspaceChange, { collection: "meals" }>;

export type SyncEvent =
    WorkspaceChange | { collection: "mealUsage"; usage: MealUsage };

export interface RevisionChanges {
    revision: number;
    events: SyncEvent[];
}

/** Identifies the ingredient relationship within one account. */
export function ingredientId({
    recipe_id,
    food_id,
}: WorkspaceRows["ingredients"][number]) {
    return `${recipe_id}#${food_id}`;
}

/** Replaces or removes records by ID while preserving unchanged rows. */
function applyRows<Row>(
    rows: Row[],
    changes: { id: string; row: Row | null }[],
    identity: (row: Row) => string,
): Row[] {
    if (!changes.length) return rows;
    const result = new Map(rows.map((row) => [identity(row), row]));
    for (const { id, row } of changes) {
        if (row === null) result.delete(id);
        else result.set(id, row);
    }
    return [...result.values()];
}

/** Folds server meal changes into a cached date window. */
export function applyMealChanges(
    meals: WorkspaceRows["meals"],
    changes: MealChange[],
) {
    return applyRows(meals, changes, ({ id }) => id);
}

/** Folds authoritative record replacements and deletions into the cached workspace. */
export function applyWorkspaceChanges(
    state: AppState,
    changes: WorkspaceChange[],
): AppState {
    const profileChange = changes.findLast(
        ({ collection }) => collection === "profile",
    );
    return {
        profile:
            profileChange?.id === state.profile.id
                ? { ...state.profile, ...profileChange.row }
                : state.profile,
        histories: applyRows(
            state.histories,
            changes.filter((change) => change.collection === "histories"),
            ({ id }) => id,
        ),
        foods: applyRows(
            state.foods,
            changes.filter((change) => change.collection === "foods"),
            ({ id }) => id,
        ),
        recipes: applyRows(
            state.recipes,
            changes.filter((change) => change.collection === "recipes"),
            ({ id }) => id,
        ),
        ingredients: applyRows(
            state.ingredients,
            changes.filter((change) => change.collection === "ingredients"),
            ingredientId,
        ),
        meals: applyMealChanges(
            state.meals,
            changes.filter((change) => change.collection === "meals"),
        ),
    };
}
