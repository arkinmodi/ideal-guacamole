import { useState } from "react";
import type { SubmitEvent } from "react";
import type { MealUsage } from "../shared/meals.ts";
import { nutrients, servingUnitSchema, units } from "../shared/model.ts";
import type {
    Category,
    Food,
    FoodInput,
    Meal,
    MealDate,
    OperationInput,
    QuickMealFoodInput,
} from "../shared/model.ts";
import { readMealWhen } from "./dates.ts";
import { versionLabel } from "./foods.tsx";
import { MealCategoryField } from "./meal-category.tsx";
import { nutrientGroups } from "./nutrition.tsx";
import type { CommitChange } from "./store.ts";

type SaveFood = (values: FoodInput) => Promise<void>;

type FoodEditorProps = {
    food?: Food;
    busy: boolean;
    onDelete?: () => Promise<void>;
} & (
    | { meal?: undefined; onSave: SaveFood; onRevise?: SaveFood }
    | {
          meal: { date: string; category?: Category };
          onSave: (food: QuickMealFoodInput, when: MealDate) => Promise<void>;
          onRevise?: undefined;
      }
);

/** Renders the shared food form with the save actions available for this food. */
function FoodEditor(props: FoodEditorProps) {
    const { food, busy, meal, onRevise, onDelete } = props;

    /** Reads food fields in their stored units and calls the requested action. */
    function submit(event: SubmitEvent<HTMLFormElement>) {
        event.preventDefault();
        if (busy) return;
        const fields = new FormData(event.currentTarget);
        const nutrition: QuickMealFoodInput = {
            name: String(fields.get("name") ?? ""),
            calories: Number(fields.get("calories")),
            ...Object.fromEntries(
                nutrients.map((field) => [field, Number(fields.get(field))]),
            ),
        };
        if (props.meal) {
            void props.onSave(nutrition, readMealWhen(fields));
            return;
        }

        const unit = servingUnitSchema.safeParse(
            Number(fields.get("serving_size_units")),
        );
        if (!unit.success) return;

        const values: FoodInput = {
            ...nutrition,
            manufacturer: String(fields.get("manufacturer") ?? ""),
            notes: String(fields.get("notes") ?? ""),
            serving_size: Number(fields.get("serving_size")),
            serving_size_units: unit.data,
        };
        const { submitter } = event.nativeEvent;
        if (
            submitter instanceof HTMLButtonElement &&
            submitter.value === "revise"
        ) {
            void onRevise?.(values);
        } else {
            void props.onSave(values);
        }
    }

    return (
        <form className="food-editor" onSubmit={submit}>
            <section className="meal-panel">
                <header className="food-editor-heading">
                    <h2>{meal ? "Meal details" : "Food details"}</h2>
                    {food && !meal && <p>{versionLabel(food)}</p>}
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
                    {meal ? (
                        <div className="meal-editor-when">
                            <label className="meal-field">
                                Date
                                <input
                                    name="date"
                                    type="date"
                                    defaultValue={meal.date}
                                    required
                                />
                            </label>
                            <MealCategoryField category={meal.category} />
                        </div>
                    ) : (
                        <>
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
                        </>
                    )}
                </div>
            </section>
            <section className="meal-panel">
                <h2>
                    {meal
                        ? "Nutrition for the whole meal"
                        : "Nutrition per serving"}
                </h2>
                <div className="food-editor-fields">
                    {!meal && (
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
                                    {Object.entries(units).map(
                                        ([unit, label]) => (
                                            <option value={unit} key={unit}>
                                                {label}
                                            </option>
                                        ),
                                    )}
                                </select>
                            </label>
                        </div>
                    )}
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
                    <summary>
                        {meal
                            ? "Optional nutrients (grams)"
                            : "Nutrients in grams per serving"}
                    </summary>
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
                                            defaultValue={
                                                meal
                                                    ? food?.[field] || undefined
                                                    : (food?.[field] ?? 0)
                                            }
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
                    {meal
                        ? food
                            ? "Save changes"
                            : "Log meal"
                        : food
                          ? "Save in place"
                          : "Add food"}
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
                        {meal ? "Delete meal" : "Delete version"}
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

/** Logs or updates a Quick Meal from the shared food form. */
export function QuickMealEditor({
    entry,
    date,
    busy,
    commit,
    onSaved,
}: {
    entry?: { meal: Meal; food: Food };
    date: string;
    busy: boolean;
    commit: CommitChange;
    onSaved: (date: string) => void;
}) {
    /** Saves the diary entry and its private food in one operation. */
    async function save(food: QuickMealFoodInput, when: MealDate) {
        const fields = { ...when, food, at: new Date().toISOString() };
        const change: OperationInput = entry
            ? { type: "meal.quick-edit", id: entry.meal.id, ...fields }
            : {
                  type: "meal.quick-log",
                  id: crypto.randomUUID(),
                  food_id: crypto.randomUUID(),
                  history_id: crypto.randomUUID(),
                  ...fields,
              };
        if (await commit(change, entry ? "Meal updated." : "Meal logged."))
            onSaved(when.consumed_on);
    }

    /** Deletes the diary entry and its private food after confirmation. */
    async function remove() {
        if (busy || !entry || !window.confirm("Delete this meal?")) return;
        if (
            await commit(
                { type: "meal.delete", id: entry.meal.id },
                "Meal deleted.",
            )
        )
            onSaved(date);
    }

    return (
        <FoodEditor
            food={entry?.food}
            meal={{
                date: entry?.meal.consumed_on ?? date,
                category: entry?.meal.category,
            }}
            busy={busy}
            onSave={save}
            onDelete={entry ? remove : undefined}
        />
    );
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
    const food = foods.find((row) => row.id === id && !row.is_hidden);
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
