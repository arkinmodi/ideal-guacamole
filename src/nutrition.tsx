import {
    nanogramsPerGram,
    nutrientGoalField,
    nutrients,
} from "../shared/model.ts";
import type { Food, Nutrient, NutrientGoals } from "../shared/model.ts";

export const nanogramsPerUnit = {
    g: nanogramsPerGram,
    mg: 1_000_000,
    µg: 1_000,
};
export type NutrientUnit = keyof typeof nanogramsPerUnit;

const nutrientNumber = new Intl.NumberFormat(undefined, {
    maximumFractionDigits: 3,
});
const goalNumber = new Intl.NumberFormat(undefined, {
    maximumFractionDigits: 9,
});

/** Initializes the totals for every tracked nutrient. */
export function emptyNutrientTotals(): Record<Nutrient, number> {
    return Object.fromEntries(
        nutrients.map((nutrient) => [nutrient, 0]),
    ) as Record<Nutrient, number>;
}

/** Adds the nutrients in a quantity expressed in the food's serving unit. */
export function addPortionNutrients(
    totals: Record<Nutrient, number>,
    food: Food,
    quantity: number,
) {
    const servings = quantity / food.serving_size;
    for (const nutrient of nutrients) {
        totals[nutrient] += (food[nutrient] ?? 0) * servings;
    }
}

export const nutrientGroups = [
    {
        heading: "Core nutrients",
        rows: [
            ["fat", "Fat", "g"],
            ["saturated_fat", "Saturated fat", "g", 1],
            ["trans_fat", "Trans fat", "g", 1],
            ["carbohydrate", "Carbohydrate", "g"],
            ["dietary_fibre", "Fibre", "g", 1],
            ["soluble_fibre", "Soluble fibre", "g", 2],
            ["insoluble_fibre", "Insoluble fibre", "g", 2],
            ["sugar", "Sugars", "g", 1],
            ["protein", "Protein", "g"],
            ["cholesterol", "Cholesterol", "mg"],
            ["sodium", "Sodium", "mg"],
            ["potassium", "Potassium", "mg"],
            ["calcium", "Calcium", "mg"],
            ["iron", "Iron", "mg"],
        ],
    },
    {
        heading: "Vitamins",
        rows: [
            ["vitamin_a", "Vitamin A", "µg"],
            ["vitamin_c", "Vitamin C", "mg"],
            ["vitamin_d", "Vitamin D", "µg"],
            ["vitamin_e", "Vitamin E", "mg"],
            ["vitamin_k", "Vitamin K", "µg"],
            ["vitamin_b1", "Thiamine (Vitamin B1)", "mg"],
            ["vitamin_b2", "Riboflavin (Vitamin B2)", "mg"],
            ["vitamin_b3", "Niacin (Vitamin B3)", "mg"],
            ["vitamin_b5", "Pantothenate (Vitamin B5)", "mg"],
            ["vitamin_b6", "Vitamin B6", "mg"],
            ["vitamin_b7", "Biotin (Vitamin B7)", "µg"],
            ["vitamin_b9", "Folate (Vitamin B9)", "µg"],
            ["vitamin_b12", "Vitamin B12", "µg"],
        ],
    },
    {
        heading: "Additional minerals",
        rows: [
            ["phosphorus", "Phosphorus", "mg"],
            ["iodide", "Iodide", "µg"],
            ["zinc", "Zinc", "mg"],
            ["selenium", "Selenium", "µg"],
            ["copper", "Copper", "mg"],
            ["magnesium", "Magnesium", "mg"],
            ["manganese", "Manganese", "mg"],
            ["chromium", "Chromium", "µg"],
            ["molybdenum", "Molybdenum", "µg"],
            ["chloride", "Chloride", "mg"],
        ],
    },
    {
        heading: "Other nutrients",
        rows: [
            ["choline", "Choline", "mg"],
            ["caffeine", "Caffeine", "mg"],
            ["taurine", "Taurine", "mg"],
        ],
    },
] as const satisfies readonly {
    heading: string;
    rows: readonly (readonly [
        nutrient: Nutrient,
        label: string,
        unit: NutrientUnit,
        depth?: 1 | 2,
    ])[];
}[];

/** Displays a nutrient total with its daily goal underneath. */
export function NutrientAmount({
    grams,
    goalNanograms = 0,
    unit,
    formatter = nutrientNumber,
}: {
    grams: number;
    goalNanograms?: number;
    unit: NutrientUnit;
    formatter?: Intl.NumberFormat;
}) {
    const scale = nanogramsPerUnit[unit];
    const total = formatter.format(grams * (nanogramsPerGram / scale));
    const goal = goalNanograms / scale;
    return (
        <>
            {total}
            {"\u00a0"}
            {unit}
            {goal > 0 && (
                <small className="nutrient-goal">
                    Goal{" "}
                    {goal < 0.001
                        ? goal.toExponential()
                        : goalNumber.format(goal)}
                    {"\u00a0"}
                    {unit}
                </small>
            )}
        </>
    );
}

/** Lists nutrient totals and their goals, with an option to omit zero totals. */
export function DailyNutrition({
    totals,
    available,
    goals,
    hideZeros = false,
}: {
    totals: Record<Nutrient, number>;
    available: boolean;
    goals?: NutrientGoals;
    hideZeros?: boolean;
}) {
    if (!available) {
        return (
            <p className="meal-empty">Nutrition is unavailable for this day.</p>
        );
    }

    return nutrientGroups.map(({ heading, rows }) => {
        const visibleRows = hideZeros
            ? rows.filter(([nutrient]) => totals[nutrient] !== 0)
            : rows;
        if (!visibleRows.length) return null;
        return (
            <section className="meal-panel" key={heading}>
                <h2>{heading}</h2>
                <dl className="nutrient-list">
                    {visibleRows.map(([nutrient, label, unit, depth]) => (
                        <div key={nutrient} data-depth={depth}>
                            <dt>{label}</dt>
                            <dd>
                                <NutrientAmount
                                    grams={totals[nutrient]}
                                    goalNanograms={
                                        goals?.[nutrientGoalField(nutrient)]
                                    }
                                    unit={unit}
                                />
                            </dd>
                        </div>
                    ))}
                </dl>
            </section>
        );
    });
}
