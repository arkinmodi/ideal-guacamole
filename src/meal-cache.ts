import type { PendingChange } from "../shared/api.ts";
import {
    combineMealUsage,
    countMealUsage,
    mealInRange,
} from "../shared/meals.ts";
import type { MealRange, MealUsage } from "../shared/meals.ts";
import { applyChange, ChangeError } from "../shared/model.ts";
import type { AppState, Meal, Operation } from "../shared/model.ts";

interface MealPatch {
    before: Meal[];
    after: Meal[];
}

export interface QueuedChange extends PendingChange {
    mealPatch?: MealPatch;
}

export interface LoadedMealRange {
    range: MealRange;
    meals: Meal[];
    through: number;
    revision: number;
}

/** Checks whether a cached UTC range fully covers a requested local day. */
export function coversMeals(
    coverage: MealRange | null,
    range: MealRange,
): boolean {
    return (
        coverage !== null &&
        coverage.start <= range.start &&
        coverage.end >= range.end
    );
}

/** Joins cached meals and an open history day with edits still waiting to sync. */
export function workspaceView(
    state: AppState,
    pending: QueuedChange[],
    history: LoadedMealRange | null,
): AppState {
    const meals = new Map(history?.meals.map((meal) => [meal.id, meal]));
    for (const meal of state.meals) meals.set(meal.id, meal);
    for (const { sequence, mealPatch } of pending) {
        if (!mealPatch || sequence <= (history?.through ?? 0)) continue;
        for (const { id } of mealPatch.before) meals.delete(id);
        for (const meal of mealPatch.after) meals.set(meal.id, meal);
    }
    const foods = new Set(state.foods.map(({ id }) => id));
    const recipes = new Set(state.recipes.map(({ id }) => id));
    return {
        ...state,
        meals: [...meals.values()]
            .filter((meal) => foods.has(meal.food_id))
            .map((meal) => ({
                ...meal,
                recipe_id:
                    meal.recipe_id && recipes.has(meal.recipe_id)
                        ? meal.recipe_id
                        : null,
            })),
    };
}

/** Applies a change and captures only the meal rows it added, modified, or removed. */
export function applyMealPatch(state: AppState, change: Operation): MealPatch {
    const before = state.meals.map((meal) => ({ ...meal }));
    applyChange(state, change, false);
    const beforeById = new Map(
        before.map((meal) => [meal.id, JSON.stringify(meal)]),
    );
    const afterById = new Map(
        state.meals.map((meal) => [meal.id, JSON.stringify(meal)]),
    );
    return {
        before: before.filter(
            (meal) => afterById.get(meal.id) !== beforeById.get(meal.id),
        ),
        after: state.meals
            .filter(
                (meal) => afterById.get(meal.id) !== beforeById.get(meal.id),
            )
            .map((meal) => ({ ...meal })),
    };
}

/** Updates the full-history usage counts using the local change and its meal rows. */
export function updateMealUsage(
    usage: MealUsage[],
    change: Operation,
    patch: MealPatch,
): MealUsage[] {
    if (change.type === "food.delete") {
        return usage.filter(({ foodId }) => foodId !== change.id);
    }
    if (change.type === "recipe.delete") {
        return combineMealUsage(
            usage.map((entry) =>
                entry.recipeId === change.id
                    ? { ...entry, recipeId: null }
                    : entry,
            ),
        );
    }
    if (!patch.before.length && !patch.after.length) return usage;
    return combineMealUsage([
        ...usage,
        ...countMealUsage(patch.before).map((entry) => ({
            ...entry,
            count: -entry.count,
        })),
        ...countMealUsage(patch.after),
    ]);
}

/**
 * Replays unacknowledged edits on a fresh server view. Before-images keep an
 * edit replayable if its source day was outside the requested ranges.
 */
export function replayMealChanges(
    state: AppState,
    pending: QueuedChange[],
    usage: MealUsage[],
    ranges: MealRange[],
): MealUsage[] {
    for (const entry of pending) {
        const { change, mealPatch } = entry;
        const original = state.meals;
        if (
            mealPatch &&
            change.type !== "food.delete" &&
            change.type !== "recipe.delete"
        ) {
            const missing = mealPatch.before.filter(
                (meal) =>
                    !ranges.some((range) => mealInRange(meal, range)) &&
                    !state.meals.some(({ id }) => id === meal.id) &&
                    state.foods.some(({ id }) => id === meal.food_id),
            );
            state.meals = [...original, ...structuredClone(missing)];
        }
        try {
            entry.mealPatch = applyMealPatch(state, change);
            usage = updateMealUsage(usage, change, entry.mealPatch);
        } catch (error) {
            if (!(error instanceof ChangeError)) throw error;
            state.meals = original;
            entry.mealPatch = undefined;
            // The server reports conflicts when it processes the queued change.
        }
    }
    return usage;
}
