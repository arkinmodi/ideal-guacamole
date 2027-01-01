import { useState } from "react";
import type { SubmitEvent } from "react";
import type { MealUsage } from "../shared/meals.ts";
import { nutrients, servingUnitSchema, units } from "../shared/model.ts";
import type { Food, FoodInput } from "../shared/model.ts";
import { versionLabel } from "./foods.tsx";
import { nutrientGroups } from "./nutrition.tsx";
import type { CommitChange } from "./store.ts";

type SaveFood = (values: FoodInput) => Promise<void>;

interface FoodEditorProps {
    food?: Food;
    busy: boolean;
    onSave: SaveFood;
    onRevise?: SaveFood;
    onDelete?: () => Promise<void>;
}

/** Renders the shared food form with the save actions available for this food. */
function FoodEditor({
    food,
    busy,
    onSave,
    onRevise,
    onDelete,
}: FoodEditorProps) {
    /** Reads food fields in their stored units and calls the requested action. */
    function submit(event: SubmitEvent<HTMLFormElement>) {
        event.preventDefault();
        if (busy) return;
        const fields = new FormData(event.currentTarget);
        const unit = servingUnitSchema.safeParse(
            Number(fields.get("serving_size_units")),
        );
        if (!unit.success) return;

        const values: FoodInput = {
            name: String(fields.get("name") ?? ""),
            manufacturer: String(fields.get("manufacturer") ?? ""),
            notes: String(fields.get("notes") ?? ""),
            calories: Number(fields.get("calories")),
            serving_size: Number(fields.get("serving_size")),
            serving_size_units: unit.data,
            ...Object.fromEntries(
                nutrients.map((field) => [field, Number(fields.get(field))]),
            ),
        };
        const { submitter } = event.nativeEvent;
        if (
            submitter instanceof HTMLButtonElement &&
            submitter.value === "revise"
        ) {
            void onRevise?.(values);
        } else {
            void onSave(values);
        }
    }

    return (
        <form className="food-editor" onSubmit={submit}>
            <section className="meal-panel">
                <header className="food-editor-heading">
                    <h2>Food details</h2>
                    {food && <p>{versionLabel(food)}</p>}
                </header>
                <div className="food-editor-fields">
                    <label className="meal-field">
                        Name
                        <input
                            name="name"
                            defaultValue={food?.name}
                            maxLength={120}
                            required
                        />
                    </label>
                    <label className="meal-field">
                        Manufacturer
                        <input
                            name="manufacturer"
                            defaultValue={food?.manufacturer}
                            maxLength={120}
                        />
                    </label>
                    <label className="meal-field">
                        Notes
                        <textarea
                            name="notes"
                            defaultValue={food?.notes}
                            maxLength={1000}
                            rows={3}
                        />
                    </label>
                </div>
            </section>
            <section className="meal-panel">
                <h2>Nutrition per serving</h2>
                <div className="food-editor-fields">
                    <div className="food-editor-pair">
                        <label className="meal-field">
                            Serving size
                            <input
                                type="number"
                                name="serving_size"
                                inputMode="decimal"
                                min="0"
                                step="any"
                                defaultValue={food?.serving_size ?? 100}
                                required
                            />
                        </label>
                        <label className="meal-field">
                            Unit
                            <select
                                name="serving_size_units"
                                defaultValue={food?.serving_size_units ?? 0}
                            >
                                {Object.entries(units).map(([unit, label]) => (
                                    <option value={unit} key={unit}>
                                        {label}
                                    </option>
                                ))}
                            </select>
                        </label>
                    </div>
                    <label className="meal-field">
                        Calories (kcal)
                        <input
                            type="number"
                            name="calories"
                            inputMode="numeric"
                            min="0"
                            defaultValue={food?.calories}
                            required
                        />
                    </label>
                </div>
                <details className="food-editor-nutrients">
                    <summary>Nutrients in grams per serving</summary>
                    {nutrientGroups.map(({ heading, rows }) => (
                        <div key={heading}>
                            <h3>{heading}</h3>
                            <div className="food-editor-fields">
                                {rows.map(([field, label]) => (
                                    <label className="meal-field" key={field}>
                                        {label}
                                        <input
                                            type="number"
                                            inputMode="decimal"
                                            min="0"
                                            step="any"
                                            name={field}
                                            defaultValue={food?.[field] ?? 0}
                                        />
                                    </label>
                                ))}
                            </div>
                        </div>
                    ))}
                </details>
            </section>
            <div className="food-editor-actions">
                <button type="submit" className="meal-primary" disabled={busy}>
                    {food ? "Save in place" : "Add food"}
                </button>
                {onRevise && (
                    <button type="submit" disabled={busy} value="revise">
                        Save as new version
                    </button>
                )}
                {onDelete && (
                    <button
                        type="button"
                        className="meal-danger"
                        disabled={busy}
                        onClick={onDelete}
                    >
                        Delete version
                    </button>
                )}
            </div>
        </form>
    );
}

/** Creates a catalog food using the same fields as the edit form. */
export function CreateFood({
    busy,
    commit,
    onSaved,
}: {
    busy: boolean;
    commit: CommitChange;
    onSaved: (id: string) => void;
}) {
    /** Saves the first version of a new food and opens it for logging. */
    async function save(values: FoodInput) {
        const id = crypto.randomUUID();
        if (
            await commit(
                {
                    type: "food.create",
                    id,
                    at: new Date().toISOString(),
                    history_id: crypto.randomUUID(),
                    food: values,
                },
                "Food saved.",
            )
        ) {
            onSaved(id);
        }
    }

    return <FoodEditor busy={busy} onSave={save} />;
}

/** Edits the selected food, including versions saved during this visit. */
export function EditFood({
    initialFoodId,
    foods,
    mealUsage,
    busy,
    commit,
    onDeleted,
}: {
    initialFoodId: string;
    foods: readonly Food[];
    mealUsage: readonly MealUsage[];
    busy: boolean;
    commit: CommitChange;
    onDeleted: () => void;
}) {
    const [id, setId] = useState(initialFoodId);
    const food = foods.find((row) => row.id === id);
    if (!food) return <p className="meal-empty">This food is unavailable.</p>;
    const historyId = food.history_id;

    /** Updates this version or creates and opens a new version of the same food. */
    async function save(values: FoodInput, action: "edit" | "revise") {
        const at = new Date().toISOString();
        if (action === "edit") {
            await commit(
                { type: "food.edit", id, at, food: values },
                "Food saved.",
            );
            return;
        }
        const nextId = crypto.randomUUID();
        if (
            await commit(
                {
                    type: "food.revise",
                    id: nextId,
                    at,
                    history_id: historyId,
                    food: values,
                },
                "Food saved.",
            )
        ) {
            setId(nextId);
        }
    }

    /** Deletes the version after confirming any affected meal rows. */
    async function remove() {
        const count = mealUsage.reduce(
            (sum, meal) => (meal.foodId === id ? sum + meal.count : sum),
            0,
        );
        if (
            count &&
            !window.confirm(
                `Deleting this version will delete ${count} logged meal rows. Delete it?`,
            )
        ) {
            return;
        }
        if (
            await commit(
                { type: "food.delete", id, confirmed_meals: count },
                "Food version deleted.",
            )
        ) {
            if (id === initialFoodId) onDeleted();
            else setId(initialFoodId);
        }
    }

    return (
        <FoodEditor
            key={id}
            food={food}
            busy={busy}
            onSave={(values) => save(values, "edit")}
            onRevise={(values) => save(values, "revise")}
            onDelete={remove}
        />
    );
}
