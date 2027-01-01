import { useId, useRef, useState } from "react";
import type { MouseEvent, ReactNode, SubmitEvent } from "react";
import { consumedDate } from "../shared/meal-date.ts";
import { mealCalories, unitLabel } from "../shared/model.ts";
import type {
    Food,
    Ingredient,
    Meal,
    OperationInput,
    Recipe,
} from "../shared/model.ts";
import { readMealWhen } from "./dates.ts";
import { mealNumber } from "./meal-feed.tsx";
import {
    addPortionNutrients,
    DailyNutrition,
    emptyNutrientTotals,
} from "./nutrition.tsx";
import { ingredientAmounts } from "./recipes.tsx";
import type { CommitChange } from "./store.ts";
import { MealCategoryField } from "./meal-category.tsx";
import type { CatalogItem } from "./workspace-route.ts";

export type MealEditorItem =
    | { kind: "food"; food: Food; meal?: Meal }
    | {
          kind: "recipe";
          recipe: Recipe;
          ingredients: Ingredient[];
          foods: ReadonlyMap<string, Food>;
      };

interface MealEditorProps {
    item: MealEditorItem;
    date: string;
    commit: CommitChange;
    busy: boolean;
    onSaved: (date: string) => void;
    onEditItem: (item: CatalogItem) => void;
}

/** Links web addresses while preserving the surrounding note text. */
function FoodNoteText({ notes }: { notes: string }) {
    const parts: ReactNode[] = [];
    let end = 0;
    for (const match of notes.matchAll(/\b(?:https?:\/\/|www\.)[^\s<>"']+/gi)) {
        const text = match[0].replace(/[.,!?;:]+$/, "");
        const open = text.match(/\(/g)?.length ?? 0;
        const close = text.match(/\)/g)?.length ?? 0;
        const trailing = text.match(/\)+$/)?.[0].length ?? 0;
        const label = text.slice(
            0,
            text.length - Math.min(trailing, Math.max(0, close - open)),
        );
        let href: string;
        try {
            href = new URL(/^www\./i.test(label) ? `https://${label}` : label)
                .href;
        } catch {
            continue;
        }
        parts.push(
            notes.slice(end, match.index),
            <a
                key={match.index}
                href={href}
                target="_blank"
                rel="noopener noreferrer"
            >
                {label}
            </a>,
        );
        end = match.index + label.length;
    }
    return (
        <p>
            {parts}
            {notes.slice(end)}
        </p>
    );
}

/** Creates a food or recipe log or edits one existing meal row. */
export function MealEditor({
    item,
    date,
    commit,
    busy,
    onSaved,
    onEditItem,
}: MealEditorProps) {
    const row = item.kind === "food" ? item.meal : undefined;
    const initialDate = row ? consumedDate(row) : date;
    const notes = item.kind === "food" ? item.food.notes.trim() : "";
    const notesDialog = useRef<HTMLDialogElement>(null);
    const notesTitleId = useId();
    const amountId = useId();
    const servingHintId = useId();
    const [amount, setAmount] = useState(() =>
        String(
            item.kind === "food"
                ? (row?.quantity_consumed ?? item.food.serving_size)
                : 1,
        ),
    );
    const quantity = Number(amount);
    const validAmount =
        amount !== "" && Number.isFinite(quantity) && quantity >= 0;
    const previewAmount = validAmount ? quantity : 0;
    const portions =
        item.kind === "food"
            ? [{ food: item.food, quantity: previewAmount }]
            : ingredientAmounts(item.ingredients, previewAmount).map(
                  ({ food_id, quantity }) => ({
                      food: item.foods.get(food_id),
                      quantity,
                  }),
              );
    const unavailable = !portions.length || portions.some(({ food }) => !food);
    const totals = emptyNutrientTotals();
    let calories = 0;
    for (const portion of portions) {
        if (!portion.food) continue;
        calories += mealCalories(
            { quantity_consumed: portion.quantity },
            portion.food,
        );
        addPortionNutrients(totals, portion.food, portion.quantity);
    }

    /** Saves the submitted values with one operation in the local outbox. */
    async function save(event: SubmitEvent<HTMLFormElement>) {
        event.preventDefault();
        if (unavailable || !validAmount) return;
        const values = new FormData(event.currentTarget);
        const selectedDate = String(values.get("date"));
        const fields = {
            ...readMealWhen(values, selectedDate),
            at: new Date().toISOString(),
        };
        const change: OperationInput =
            item.kind === "recipe"
                ? {
                      type: "recipe.log",
                      id: item.recipe.id,
                      ingredients: ingredientAmounts(
                          item.ingredients,
                          quantity,
                      ),
                      ...fields,
                  }
                : row
                  ? {
                        type: "meal.edit",
                        id: row.id,
                        quantity_consumed: quantity,
                        ...fields,
                    }
                  : {
                        type: "meal.log",
                        id: crypto.randomUUID(),
                        food_id: item.food.id,
                        quantity_consumed: quantity,
                        ...fields,
                    };
        if (await commit(change, row ? "Meal updated." : "Meal logged."))
            onSaved(selectedDate);
    }

    /** Removes just the selected meal, including when it came from a recipe. */
    async function remove() {
        if (!row || !window.confirm("Delete this meal?")) return;
        if (await commit({ type: "meal.delete", id: row.id }, "Meal deleted."))
            onSaved(date);
    }

    /** Dismisses backdrop clicks while allowing clicks inside the dialog. */
    function dismissNotesOnBackdrop(event: MouseEvent<HTMLDialogElement>) {
        const { currentTarget, target, clientX, clientY } = event;
        if (currentTarget !== target) return;
        const { left, right, top, bottom } =
            currentTarget.getBoundingClientRect();
        if (
            clientX < left ||
            clientX > right ||
            clientY < top ||
            clientY > bottom
        ) {
            currentTarget.close();
        }
    }

    return (
        <div className="meal-editor">
            <section className="meal-panel">
                <h2>
                    {item.kind === "food" ? item.food.name : item.recipe.name}
                </h2>
                {item.kind === "food" && item.food.manufacturer && (
                    <p className="meal-editor-brand">
                        {item.food.manufacturer}
                    </p>
                )}
                {notes && (
                    <>
                        <button
                            className="meal-notes-trigger"
                            type="button"
                            aria-haspopup="dialog"
                            onClick={() => notesDialog.current?.showModal()}
                        >
                            View notes
                        </button>
                        <dialog
                            ref={notesDialog}
                            className="meal-notes-dialog"
                            aria-labelledby={notesTitleId}
                            onClick={dismissNotesOnBackdrop}
                        >
                            <header>
                                <h2 id={notesTitleId}>Food notes</h2>
                                <button
                                    type="button"
                                    onClick={() => notesDialog.current?.close()}
                                >
                                    Close
                                </button>
                            </header>
                            <FoodNoteText notes={notes} />
                        </dialog>
                    </>
                )}
                {unavailable ? (
                    <p>Add ingredients before logging this recipe.</p>
                ) : (
                    <form className="meal-editor-form" onSubmit={save}>
                        <div className="meal-field">
                            <label htmlFor={amountId}>
                                {item.kind === "food"
                                    ? `Amount (${unitLabel(item.food.serving_size_units)})`
                                    : "Servings"}
                            </label>
                            <input
                                id={amountId}
                                name="amount"
                                type="number"
                                inputMode="decimal"
                                min="0"
                                step="any"
                                value={amount}
                                aria-describedby={servingHintId}
                                onChange={(event) =>
                                    setAmount(event.currentTarget.value)
                                }
                                required
                            />
                            <p
                                id={servingHintId}
                                className="meal-editor-serving"
                            >
                                Suggested serving:{" "}
                                {item.kind === "food"
                                    ? `${item.food.serving_size} ${unitLabel(item.food.serving_size_units, item.food.serving_size)}`
                                    : "1 serving"}
                            </p>
                        </div>
                        <div className="meal-editor-when">
                            <label className="meal-field">
                                Date
                                <input
                                    name="date"
                                    type="date"
                                    defaultValue={initialDate}
                                    required
                                />
                            </label>
                            <MealCategoryField category={row?.category} />
                        </div>
                        <button
                            type="submit"
                            className="meal-primary meal-editor-submit"
                            disabled={busy || !validAmount}
                        >
                            {row ? "Save changes" : "Log meal"}
                        </button>
                        {row && (
                            <button
                                type="button"
                                className="meal-danger"
                                disabled={busy}
                                onClick={remove}
                            >
                                Delete meal
                            </button>
                        )}
                    </form>
                )}
            </section>
            {!unavailable && (
                <section
                    className="meal-editor-nutrition"
                    aria-labelledby="meal-editor-nutrition"
                >
                    <header className="meal-editor-nutrition-heading">
                        <h2 id="meal-editor-nutrition">Nutrition</h2>
                        {validAmount && (
                            <strong aria-live="polite">
                                {mealNumber.format(calories)} kcal
                            </strong>
                        )}
                    </header>
                    {validAmount ? (
                        <DailyNutrition totals={totals} available hideZeros />
                    ) : (
                        <p className="meal-empty">
                            Enter an amount to see nutrition.
                        </p>
                    )}
                </section>
            )}
            {!row && (
                <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                        onEditItem(
                            item.kind === "food"
                                ? { kind: "food", id: item.food.id }
                                : { kind: "recipe", id: item.recipe.id },
                        )
                    }
                >
                    {item.kind === "food" ? "Edit food" : "Edit recipe"}
                </button>
            )}
        </div>
    );
}
