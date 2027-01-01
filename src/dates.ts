import { offlineMealDays, weeklyMealDays } from "../shared/meals.ts";
import type { MealRange } from "../shared/meals.ts";
import { categorySchema } from "../shared/model.ts";
import type { Category, MealDate } from "../shared/model.ts";

/** Formats a date component with at least two digits. */
function pad(value: number) {
    return String(value).padStart(2, "0");
}

/** Formats a date as `YYYY-MM-DD` in the browser's local time zone. */
export function localDate(date = new Date()) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Returns the local midnight used for stable recipe ingredient IDs. */
function localDayStart(date: string): string {
    const [year, month, day] = date.split("-").map(Number);
    const midnight = new Date(2000, 0, 1, 12);
    midnight.setFullYear(year, month - 1, day);
    midnight.setHours(0, 0, 0, 0);
    return midnight.toISOString();
}

/** Adds calendar days without introducing a time zone or daylight-saving shift. */
export function shiftDate(date: string, offset: number): string {
    const day = new Date(date);
    day.setUTCDate(day.getUTCDate() + offset);
    return day.toISOString().slice(0, 10);
}

/** Covers one calendar day, excluding the next day. */
export function mealDayRange(date: string): MealRange {
    return { start: date, end: shiftDate(date, 1) };
}

/** Covers the selected local day and the six preceding calendar days. */
export function mealWeek(date: string): MealRange {
    return {
        start: shiftDate(date, 1 - weeklyMealDays),
        end: shiftDate(date, 1),
    };
}

/**
 * Records a meal's calendar date and category.
 *
 * @param date - Local date in `YYYY-MM-DD` format.
 * @param category - Meal group chosen by the user.
 */
export function mealWhen(date: string, category: Category): MealDate {
    return {
        category,
        day_start: localDayStart(date),
        consumed_on: date,
    };
}

/**
 * Reads the meal date and category from a submitted form.
 *
 * @param values - Form data containing the date and category.
 * @param date - Selected local date. Defaults to the form's date field.
 */
export function readMealWhen(
    values: FormData,
    date = String(values.get("date") ?? ""),
) {
    return mealWhen(date, categorySchema.parse(values.get("category")));
}

/** Returns the configured offline meal window, including the current day. */
export function recentMealRange(today: string): MealRange {
    return {
        start: shiftDate(today, 1 - offlineMealDays),
        end: shiftDate(today, 1),
    };
}
