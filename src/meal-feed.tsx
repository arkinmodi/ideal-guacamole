import { mealInRange, weeklyMealDays } from "../shared/meals.ts";
import type { MealRange } from "../shared/meals.ts";
import {
    categories,
    mealCalories,
    nanogramsPerGram,
    nutrientGoalField,
    unitLabel,
} from "../shared/model.ts";
import type {
    AppState,
    Food,
    Meal,
    Nutrient,
    NutrientGoals,
} from "../shared/model.ts";
import { shiftDate } from "./dates.ts";
import {
    addPortionNutrients,
    emptyNutrientTotals,
    NutrientAmount,
} from "./nutrition.tsx";

export const mealNumber = new Intl.NumberFormat(undefined, {
    maximumFractionDigits: 1,
});
const dayFormat = new Intl.DateTimeFormat(undefined, {
    month: "long",
    day: "numeric",
    year: "numeric",
});

export interface MealEntry {
    meal: Meal;
    food: Food;
    recipeName?: string;
}

export interface MealDayView {
    entries: MealEntry[];
    calories: number;
    average: number;
    nutrientTotals: Record<Nutrient, number>;
}

/** Builds the selected day's entries and nutrition from the cached week. */
export function buildMealDay(
    state: AppState,
    day: MealRange,
    week: MealRange,
): MealDayView {
    const foods = new Map(state.foods.map((food) => [food.id, food]));
    const recipes = new Map(
        state.recipes.map((recipe) => [recipe.id, recipe.name]),
    );
    const entries: MealEntry[] = [];
    let calories = 0;
    let weeklyCalories = 0;
    const nutrientTotals = emptyNutrientTotals();

    for (const meal of state.meals) {
        if (!mealInRange(meal, week)) continue;
        const food = foods.get(meal.food_id);
        if (!food) continue;
        const energy = mealCalories(meal, food);
        weeklyCalories += energy;
        if (!mealInRange(meal, day)) continue;
        calories += energy;
        addPortionNutrients(nutrientTotals, food, meal.quantity_consumed);
        entries.push({
            meal,
            food,
            recipeName: meal.recipe_id
                ? recipes.get(meal.recipe_id)
                : undefined,
        });
    }
    entries.sort(
        (a, b) =>
            Date.parse(a.meal.created_at) - Date.parse(b.meal.created_at) ||
            a.meal.id.localeCompare(b.meal.id),
    );
    return {
        entries,
        calories,
        average: weeklyCalories / weeklyMealDays,
        nutrientTotals,
    };
}

/** Shows the selected day with controls for adjacent days and direct date selection. */
export function MealDateHeader({
    date,
    onDate,
}: {
    date: string;
    onDate: (date: string) => void;
}) {
    return (
        <header className="meal-date-header">
            <button
                type="button"
                aria-label="Previous day"
                onClick={() => onDate(shiftDate(date, -1))}
            >
                ‹
            </button>
            <h1 className="meal-date-title">
                <span className="meal-date-display">
                    <span className="meal-date-icon" aria-hidden="true" />
                    <span>
                        {dayFormat.format(new Date(`${date}T12:00:00`))}
                    </span>
                </span>
                <input
                    type="date"
                    aria-label="Log date"
                    value={date}
                    onChange={(event) => {
                        if (event.target.value) onDate(event.target.value);
                    }}
                />
            </h1>
            <button
                type="button"
                aria-label="Next day"
                onClick={() => onDate(shiftDate(date, 1))}
            >
                ›
            </button>
        </header>
    );
}

/** Displays the day's calorie goal and the rolling seven-day average. */
export function CalorieSummary({
    view,
    goal,
    dayAvailable,
    weekAvailable,
}: {
    view: MealDayView;
    goal: number;
    dayAvailable: boolean;
    weekAvailable: boolean;
}) {
    const { calories, average } = view;
    const remaining = goal - calories;
    const overGoal = goal > 0 && calories > goal;
    return (
        <section
            className="calorie-summary"
            aria-label="Calorie summary"
            data-over-goal={overGoal || undefined}
        >
            {goal > 0 && dayAvailable && (
                <progress
                    className="meal-goal-progress"
                    aria-label="Daily calorie goal"
                    value={Math.min(calories, goal)}
                    max={goal}
                />
            )}
            <div className="calorie-summary-row">
                <strong>
                    {dayAvailable
                        ? `${mealNumber.format(calories)}${goal > 0 ? ` / ${mealNumber.format(goal)}` : ""} kcal`
                        : "Daily calories unavailable"}
                </strong>
                {goal > 0 && dayAvailable && (
                    <span>
                        {mealNumber.format(Math.abs(remaining))} kcal{" "}
                        {overGoal ? "over" : "left"}
                    </span>
                )}
            </div>
            <p>
                Weekly average:{" "}
                {weekAvailable
                    ? `${mealNumber.format(average)} kcal`
                    : "Unavailable"}
            </p>
        </section>
    );
}

/** Displays the individual food rows logged for the day, grouped by category. */
export function MealFeed({
    entries,
    historyMessage,
    onEdit,
}: {
    entries: MealEntry[];
    historyMessage: string | null;
    onEdit: (id: string) => void;
}) {
    return (
        <section className="meal-feed" aria-label="Meal history">
            {historyMessage && (
                <p role="status" className="meal-empty">
                    {historyMessage}
                </p>
            )}
            {!entries.length && !historyMessage && (
                <div className="meal-empty">
                    <strong>No meals logged</strong>
                    <p>Use + to log a meal.</p>
                </div>
            )}
            {categories.map((category) => {
                const group = entries.filter(
                    ({ meal }) => meal.category === category,
                );
                if (!group.length) return null;
                return (
                    <section className="meal-category" key={category}>
                        <h2>{category}</h2>
                        <ul className="meal-list">
                            {group.map(({ meal, food, recipeName }) => (
                                <li key={meal.id}>
                                    <button
                                        type="button"
                                        className="meal-row"
                                        onClick={() => onEdit(meal.id)}
                                    >
                                        <span className="meal-row-copy">
                                            <strong>{food.name}</strong>
                                            <span className="meal-row-meta">
                                                {food.is_hidden
                                                    ? "Quick Meal"
                                                    : food.manufacturer ||
                                                      recipeName ||
                                                      `${mealNumber.format(meal.quantity_consumed)} ${unitLabel(food.serving_size_units, meal.quantity_consumed)}`}
                                            </span>
                                        </span>
                                        <span className="meal-row-value">
                                            {mealNumber.format(
                                                mealCalories(meal, food),
                                            )}{" "}
                                            <span>kcal</span>
                                        </span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </section>
                );
            })}
        </section>
    );
}

const macroRows = [
    ["protein", "Protein", "g"],
    ["sugar", "Sugar", "g"],
    ["fat", "Fat", "g"],
    ["dietary_fibre", "Fibre", "g"],
    ["caffeine", "Caffeine", "mg"],
    ["sodium", "Sodium", "mg"],
] as const;

/** Shows selected nutrient totals and goals for the day. */
export function DailyMacros({
    view,
    available,
    goals,
}: {
    view: MealDayView;
    available: boolean;
    goals?: NutrientGoals;
}) {
    const totals = view.nutrientTotals;
    return (
        <section
            className="meal-macros-summary"
            aria-label="Daily nutrient totals"
        >
            {available ? (
                <dl className="meal-macros">
                    {macroRows.map(([nutrient, label, unit]) => {
                        const total = totals[nutrient];
                        const totalNanograms = Math.round(
                            total * nanogramsPerGram,
                        );
                        const goal = goals?.[nutrientGoalField(nutrient)] ?? 0;
                        const overGoal = goal > 0 && totalNanograms > goal;
                        return (
                            <div key={nutrient}>
                                <dt>{label}</dt>
                                <dd data-over-goal={overGoal || undefined}>
                                    <NutrientAmount
                                        grams={total}
                                        goalNanograms={goal}
                                        unit={unit}
                                        formatter={mealNumber}
                                    />
                                    {goal > 0 && (
                                        <progress
                                            className="meal-goal-progress"
                                            aria-label={`Daily ${label.toLowerCase()} goal`}
                                            aria-valuetext={
                                                overGoal
                                                    ? "Over goal"
                                                    : undefined
                                            }
                                            value={Math.min(
                                                totalNanograms,
                                                goal,
                                            )}
                                            max={goal}
                                        />
                                    )}
                                </dd>
                            </div>
                        );
                    })}
                </dl>
            ) : (
                <p>Nutrition is unavailable for this day.</p>
            )}
        </section>
    );
}
