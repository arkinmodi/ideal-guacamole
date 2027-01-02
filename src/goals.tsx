import { useState } from "react";
import type { SubmitEvent } from "react";
import type { Nutrient, NutrientGoals, Profile } from "../shared/model.ts";
import { convertNutrientAmount, nutrientGroups } from "./nutrition.tsx";
import type { NutrientUnit } from "./nutrition.tsx";
import type { CommitChange } from "./store.ts";

type GoalField = "calorie_goal" | Nutrient;
type GoalDraft = Partial<Record<GoalField, string>>;

/** Edits the daily calorie and nutrient goals together. */
export function GoalsForm({
    profile,
    busy,
    commit,
    onSaved,
}: {
    profile: Profile;
    busy: boolean;
    commit: CommitChange;
    onSaved: () => void;
}) {
    const [draft, setDraft] = useState<GoalDraft>({});
    const changed = Object.keys(draft).length > 0;

    /** Saves only the edited goals so other goals can sync independently. */
    async function saveGoals(event: SubmitEvent<HTMLFormElement>) {
        event.preventDefault();
        if (busy || !changed) return;

        const nutrient_goals: NutrientGoals = {};
        for (const { rows } of nutrientGroups) {
            for (const [nutrient, , unit] of rows) {
                const value = draft[nutrient];
                if (value !== undefined) {
                    nutrient_goals[nutrient] = convertNutrientAmount(
                        Number(value),
                        unit,
                        "to-grams",
                    );
                }
            }
        }
        const calorie_goal = draft.calorie_goal;
        if (
            await commit(
                {
                    type: "profile.set-goals",
                    calorie_goal:
                        calorie_goal === undefined
                            ? undefined
                            : Number(calorie_goal),
                    nutrient_goals,
                },
                "Goals saved.",
            )
        ) {
            onSaved();
        }
    }

    /** Renders a goal field in the same unit used for its daily total. */
    function goalInput(
        field: GoalField,
        label: string,
        unit: NutrientUnit | "kcal",
        goal: number,
    ) {
        return (
            <label className="meal-field" key={field}>
                {label} ({unit})
                <input
                    type="number"
                    inputMode={unit === "kcal" ? "numeric" : "decimal"}
                    min={0}
                    max={unit === "kcal" ? Number.MAX_SAFE_INTEGER : undefined}
                    step={unit === "kcal" ? 1 : "any"}
                    required
                    value={draft[field] ?? String(goal)}
                    disabled={busy}
                    onChange={({ currentTarget }) => {
                        const { value, valueAsNumber } = currentTarget;
                        setDraft((previous) => {
                            const next = { ...previous };
                            if (valueAsNumber === goal) delete next[field];
                            else next[field] = value;
                            return next;
                        });
                    }}
                />
            </label>
        );
    }

    return (
        <form
            className="meal-goal-form"
            onSubmit={saveGoals}
            aria-describedby="goal-help"
        >
            <p id="goal-help">Enter 0 to turn off any daily goal.</p>
            <section className="meal-panel">
                {goalInput(
                    "calorie_goal",
                    "Calories",
                    "kcal",
                    profile.calorie_goal,
                )}
            </section>
            {nutrientGroups.map(({ heading, rows }) => (
                <section className="meal-panel" key={heading}>
                    <h2>{heading}</h2>
                    <div className="meal-goal-fields">
                        {rows.map(([nutrient, label, unit]) =>
                            goalInput(
                                nutrient,
                                label,
                                unit,
                                convertNutrientAmount(
                                    profile.nutrient_goals?.[nutrient] ?? 0,
                                    unit,
                                    "from-grams",
                                ),
                            ),
                        )}
                    </div>
                </section>
            ))}
            <div className="meal-goal-actions">
                <button
                    type="submit"
                    className="meal-primary"
                    disabled={busy || !changed}
                >
                    Save goals
                </button>
            </div>
        </form>
    );
}
