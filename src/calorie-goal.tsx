import { useState } from "react";
import type { FormEvent } from "react";
import type { CommitChange } from "./store.ts";

/** Edits the goal displayed in the Meals summary. */
export function CalorieGoalForm({
    goal,
    busy,
    commit,
}: {
    goal: number;
    busy: boolean;
    commit: CommitChange;
}) {
    const [draft, setDraft] = useState<string | null>(null);
    const value = draft ?? String(goal);

    async function saveGoal(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const calorie_goal = Number(value);
        if (calorie_goal === goal) return;
        if (
            await commit(
                { type: "profile.set-calorie-goal", calorie_goal },
                "Calorie goal saved.",
            )
        ) {
            setDraft(null);
        }
    }

    return (
        <form className="meal-goal-form" onSubmit={saveGoal}>
            <label className="meal-field">
                Daily calorie goal (kcal)
                <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={Number.MAX_SAFE_INTEGER}
                    step={1}
                    required
                    aria-describedby="calorie-goal-help"
                    value={value}
                    disabled={busy}
                    onChange={(event) => setDraft(event.target.value)}
                />
            </label>
            <p id="calorie-goal-help">Enter 0 to turn off the goal.</p>
            <button
                type="submit"
                className="meal-primary"
                disabled={busy || value === String(goal)}
            >
                Save goal
            </button>
        </form>
    );
}
