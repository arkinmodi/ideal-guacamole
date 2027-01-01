import { useId, useState } from "react";
import type { SubmitEvent } from "react";
import type { MealUsage } from "../shared/meals.ts";
import { unitLabel } from "../shared/model.ts";
import type { AppState, Ingredient, Recipe } from "../shared/model.ts";
import { FoodPicker, versionLabel } from "./foods.tsx";
import { readMealWhen } from "./dates.ts";
import type { CommitChange } from "./store.ts";
import { MealCategoryField } from "./meal-category.tsx";

/** Scales each ingredient amount by the number of servings. */
export function ingredientAmounts(
    ingredients: Ingredient[],
    servings: number,
): Ingredient[] {
    return ingredients.map(({ food_id, quantity }) => ({
        food_id,
        quantity: quantity * servings,
    }));
}

type RecipeEditorProps = {
    state: AppState;
    commit: CommitChange;
    busy: boolean;
} & (
    | {
          recipe?: undefined;
          date: string;
          onCreated: (id: string) => void;
          onLogged: () => void;
      }
    | {
          recipe: Recipe;
          mealUsage: readonly MealUsage[];
          onDeleted: () => void;
      }
);

/** Renders a single recipe form for creating, editing, or logging once. */
export function RecipeEditor(props: RecipeEditorProps) {
    const { recipe, state, commit, busy } = props;
    const saveFormId = useId();
    const [ingredients, setIngredients] = useState<Ingredient[]>(() =>
        state.ingredients.filter((row) => row.recipe_id === recipe?.id),
    );
    const [foodId, setFoodId] = useState("");
    const [once, setOnce] = useState(false);
    const [error, setError] = useState("");
    const food = state.foods.find((row) => row.id === foodId);

    /** Adds the selected food and amount if the food is absent from the draft. */
    function addIngredient(event: SubmitEvent<HTMLFormElement>) {
        event.preventDefault();
        if (busy || !food) return;
        if (ingredients.some((row) => row.food_id === foodId)) {
            setError("This food is already an ingredient.");
            return;
        }
        const values = new FormData(event.currentTarget);
        setIngredients([
            ...ingredients,
            { food_id: foodId, quantity: Number(values.get("amount")) },
        ]);
        setFoodId("");
        setError("");
        event.currentTarget.reset();
    }

    /** Saves the recipe definition or logs a one-time recipe immediately. */
    async function save(event: SubmitEvent<HTMLFormElement>) {
        event.preventDefault();
        if (busy) return;
        const values = new FormData(event.currentTarget);
        const id = recipe?.id ?? crypto.randomUUID();
        const name = String(values.get("name") ?? "");
        setError("");
        if (!props.recipe && once) {
            if (!ingredients.length) {
                setError("Add an ingredient before logging this recipe.");
                return;
            }
            if (
                await commit(
                    {
                        type: "recipe.once",
                        id,
                        name,
                        at: new Date().toISOString(),
                        ...readMealWhen(values, props.date),
                        ingredients: ingredientAmounts(
                            ingredients,
                            Number(values.get("servings")),
                        ),
                    },
                    "Recipe logged.",
                )
            ) {
                props.onLogged();
            }
            return;
        }
        const saved = await commit(
            { type: "recipe.save", id, name, create: !recipe, ingredients },
            "Recipe saved.",
        );
        if (saved && !props.recipe) props.onCreated(id);
    }

    /** Deletes the recipe after confirming any affected meal rows. */
    async function remove() {
        if (!props.recipe) return;
        const { recipe, mealUsage, onDeleted } = props;
        const count = mealUsage.reduce(
            (sum, meal) =>
                meal.recipeId === recipe.id ? sum + meal.count : sum,
            0,
        );
        if (
            count &&
            !window.confirm(
                `The ${count} logged meal rows will appear individually. Delete this recipe?`,
            )
        ) {
            return;
        }
        if (
            await commit(
                {
                    type: "recipe.delete",
                    id: recipe.id,
                    confirmed_meals: count,
                },
                "Recipe deleted.",
            )
        ) {
            onDeleted();
        }
    }

    return (
        <div className="recipe-editor">
            <section className="meal-panel">
                <h2>Recipe details</h2>
                <label className="meal-field">
                    Recipe name
                    <input
                        form={saveFormId}
                        name="name"
                        defaultValue={recipe?.name}
                        maxLength={120}
                        required
                    />
                </label>
            </section>
            <section className="meal-panel">
                <h2>Ingredients</h2>
                {ingredients.length > 0 && (
                    <ul className="recipe-ingredients">
                        {ingredients.map(({ food_id, quantity }) => {
                            const item = state.foods.find(
                                ({ id }) => id === food_id,
                            );
                            const name = item?.name ?? "Unavailable food";
                            return (
                                <li className="recipe-ingredient" key={food_id}>
                                    <div>
                                        <strong>{name}</strong>
                                        {item && (
                                            <span className="meal-row-meta">
                                                {versionLabel(item)}
                                            </span>
                                        )}
                                    </div>
                                    <label className="meal-field">
                                        Amount{" "}
                                        {item &&
                                            `(${unitLabel(item.serving_size_units)})`}
                                        <input
                                            aria-label={`Amount for ${name}`}
                                            type="number"
                                            inputMode="decimal"
                                            min="0"
                                            step="any"
                                            value={quantity}
                                            onChange={(event) => {
                                                const amount = Number(
                                                    event.currentTarget.value,
                                                );
                                                setIngredients((draft) =>
                                                    draft.map((row) =>
                                                        row.food_id === food_id
                                                            ? {
                                                                  ...row,
                                                                  quantity:
                                                                      amount,
                                                              }
                                                            : row,
                                                    ),
                                                );
                                            }}
                                        />
                                    </label>
                                    <button
                                        type="button"
                                        aria-label={`Remove ingredient ${name}`}
                                        disabled={busy}
                                        onClick={() => {
                                            setIngredients((draft) =>
                                                draft.filter(
                                                    (row) =>
                                                        row.food_id !== food_id,
                                                ),
                                            );
                                            setError("");
                                        }}
                                    >
                                        Remove ingredient
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                )}
                <form className="recipe-editor-fields" onSubmit={addIngredient}>
                    <FoodPicker
                        state={state}
                        value={foodId}
                        onChange={setFoodId}
                        label="Ingredient food"
                    />
                    <label className="meal-field">
                        Amount{" "}
                        {food && `(${unitLabel(food.serving_size_units)})`}
                        <input
                            type="number"
                            name="amount"
                            inputMode="decimal"
                            min="0"
                            step="any"
                            required
                        />
                    </label>
                    <button type="submit" disabled={busy || !food}>
                        Add ingredient
                    </button>
                </form>
            </section>
            <form className="recipe-editor" id={saveFormId} onSubmit={save}>
                {once && (
                    <section className="meal-panel">
                        <h2>One-time meal</h2>
                        <div className="meal-editor-when">
                            <label className="meal-field">
                                Servings
                                <input
                                    name="servings"
                                    type="number"
                                    inputMode="decimal"
                                    min="0"
                                    step="any"
                                    defaultValue="1"
                                    required
                                />
                            </label>
                            <MealCategoryField />
                        </div>
                    </section>
                )}
                {error && (
                    <p className="meal-feedback" role="alert">
                        {error}
                    </p>
                )}
                <div className="recipe-editor-actions">
                    <button
                        type="submit"
                        className="meal-primary"
                        disabled={busy}
                    >
                        {once ? "Log once" : "Save recipe"}
                    </button>
                    {recipe ? (
                        <button
                            type="button"
                            className="meal-danger"
                            disabled={busy}
                            onClick={remove}
                        >
                            Delete recipe
                        </button>
                    ) : (
                        <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                                setOnce(!once);
                                setError("");
                            }}
                        >
                            {once
                                ? "Make a saved recipe"
                                : "Make a one-time recipe"}
                        </button>
                    )}
                </div>
            </form>
        </div>
    );
}
