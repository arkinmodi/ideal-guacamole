import type { MealDate } from "./model.ts";

/** Recovers a legacy calendar date by rounding its day start to the nearest UTC midnight. */
export function dateFromDayStart(value: string): string {
    return value.length === 10
        ? value
        : new Date(Date.parse(value) + 12 * 60 * 60 * 1000)
              .toISOString()
              .slice(0, 10);
}

/** Reads the logged day, using the day boundary for older timestamp records. */
export function consumedDate(meal: MealDate): string {
    return meal.consumed_on.length === 10
        ? meal.consumed_on
        : dateFromDayStart(meal.day_start);
}

/** Converts a stored meal or meal command to a date without changing its identity. */
export function withConsumedDate<Row extends MealDate>(row: Row): Row {
    const consumed_on = consumedDate(row);
    return row.consumed_on === consumed_on ? row : { ...row, consumed_on };
}
