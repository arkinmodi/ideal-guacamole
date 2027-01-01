import type { Meal } from "./model.ts";
import { consumedDate } from "./meal-date.ts";

export const offlineMealDays = 90;
export const weeklyMealDays = 7;

export interface MealRange {
    start: string;
    end: string;
}

export interface MealUsage {
    foodId: string;
    recipeId: string | null;
    count: number;
}

/** Checks whether the meal falls within the half-open calendar date range. */
export function mealInRange(meal: Meal, range: MealRange): boolean {
    const date = consumedDate(meal);
    return date >= range.start && date < range.end;
}

/** Counts meals by food and recipe without retaining the individual rows. */
export function countMealUsage(meals: Meal[]): MealUsage[] {
    return combineMealUsage(
        meals.map((meal) => ({
            foodId: meal.food_id,
            recipeId: meal.recipe_id,
            count: 1,
        })),
    );
}

/** Sums counts for matching food and recipe pairs, dropping empty pairs. */
export function combineMealUsage(usage: MealUsage[]): MealUsage[] {
    return sumMealUsage(usage).filter(({ count }) => count > 0);
}

/** Sums signed updates to meal counts, retaining both increases and decreases. */
export function sumMealUsage(usage: MealUsage[]): MealUsage[] {
    const totals = new Map<string, MealUsage>();
    for (const { foodId, recipeId, count } of usage) {
        const key = JSON.stringify([foodId, recipeId]);
        const current = totals.get(key);
        if (current) current.count += count;
        else totals.set(key, { foodId, recipeId, count });
    }
    return [...totals.values()].filter(({ count }) => count !== 0);
}
