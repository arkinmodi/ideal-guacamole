import { useState } from "react";
import { mealCalories, searchFoods, unitLabel } from "../shared/model.ts";
import type { AppState, Food } from "../shared/model.ts";
import { versionLabel } from "./foods.tsx";
import { mealNumber } from "./meal-feed.tsx";
import type { CatalogItem } from "./workspace-route.ts";

const searchPageSize = 20;

interface MealSearchProps {
    state: AppState;
    query: string;
    onQuery: (query: string) => void;
    onSelect: (item: CatalogItem) => void;
    onQuickMeal: () => void;
    onCreateFood: () => void;
    onCreateRecipe: () => void;
}

/** Searches foods and saved recipes from the local catalog. */
export function MealSearch({
    state,
    query,
    onQuery,
    onSelect,
    onQuickMeal,
    onCreateFood,
    onCreateRecipe,
}: MealSearchProps) {
    const [visibleCount, setVisibleCount] = useState(searchPageSize);
    const term = query.trim().toLowerCase();
    const foodsById = new Map(state.foods.map((food) => [food.id, food]));
    const latestIds = new Set(
        state.histories.map(({ latest_food_id }) => latest_food_id),
    );
    const matches = searchFoods(state, query);
    const previous = state.foods
        .filter(
            (food) =>
                !food.is_hidden &&
                !latestIds.has(food.id) &&
                [food.name, food.manufacturer, food.notes].some((value) =>
                    value.toLowerCase().includes(term),
                ),
        )
        .sort((a, b) => a.name.localeCompare(b.name));
    const recipes = state.recipes
        .filter(
            ({ name, ad_hoc }) => !ad_hoc && name.toLowerCase().includes(term),
        )
        .sort((a, b) => a.name.localeCompare(b.name));
    const resultCount = matches.length + recipes.length + previous.length;
    const visibleFoods = matches.slice(0, visibleCount);
    const visibleRecipes = recipes.slice(0, visibleCount - visibleFoods.length);
    const visiblePrevious = previous.slice(
        0,
        visibleCount - visibleFoods.length - visibleRecipes.length,
    );

    /** Renders a food version that can be chosen for the new meal. */
    function foodRow(food: Food, previousVersion = false) {
        const portion = `${mealNumber.format(food.serving_size)} ${unitLabel(food.serving_size_units, food.serving_size)}`;
        const detail = previousVersion ? versionLabel(food) : portion;
        return (
            <li key={food.id}>
                <button
                    className="meal-row"
                    type="button"
                    onClick={() => onSelect({ kind: "food", id: food.id })}
                >
                    <span className="meal-row-copy">
                        <strong>{food.name}</strong>
                        <span className="meal-row-meta">
                            {[food.manufacturer, detail]
                                .filter(Boolean)
                                .join(" · ")}
                        </span>
                    </span>
                    <span className="meal-row-value">
                        {mealNumber.format(food.calories)} <span>kcal</span>
                    </span>
                </button>
            </li>
        );
    }

    return (
        <div className="meal-search">
            <label className="meal-field">
                Search foods and recipes
                <input
                    type="search"
                    value={query}
                    onChange={(event) => {
                        onQuery(event.target.value);
                        setVisibleCount(searchPageSize);
                    }}
                    placeholder="Name or brand"
                />
            </label>
            <button
                type="button"
                className="meal-add meal-add-quick"
                onClick={onQuickMeal}
            >
                <span className="meal-add-icon" aria-hidden="true" />
                Quick Meal
            </button>
            <button
                type="button"
                className="meal-library-action"
                onClick={onCreateFood}
            >
                Create food
            </button>
            <button
                type="button"
                className="meal-library-action"
                onClick={onCreateRecipe}
            >
                Create recipe
            </button>
            {visibleFoods.length > 0 && (
                <section className="meal-category">
                    <h2>Foods</h2>
                    <ul className="meal-list">
                        {visibleFoods.map(({ food_id }) => {
                            const food = foodsById.get(food_id);
                            return food && foodRow(food);
                        })}
                    </ul>
                </section>
            )}
            {visibleRecipes.length > 0 && (
                <section className="meal-category">
                    <h2>Recipes</h2>
                    <ul className="meal-list">
                        {visibleRecipes.map((recipe) => {
                            const ingredients = state.ingredients.filter(
                                ({ recipe_id }) => recipe_id === recipe.id,
                            );
                            const calories = ingredients.reduce(
                                (total, { food_id, quantity }) => {
                                    const food = foodsById.get(food_id);
                                    return (
                                        total +
                                        (food
                                            ? mealCalories(
                                                  {
                                                      quantity_consumed:
                                                          quantity,
                                                  },
                                                  food,
                                              )
                                            : 0)
                                    );
                                },
                                0,
                            );
                            return (
                                <li key={recipe.id}>
                                    <button
                                        className="meal-row"
                                        type="button"
                                        onClick={() =>
                                            onSelect({
                                                kind: "recipe",
                                                id: recipe.id,
                                            })
                                        }
                                    >
                                        <span className="meal-row-copy">
                                            <strong>{recipe.name}</strong>
                                            <span className="meal-row-meta">
                                                {ingredients.length
                                                    ? "1 serving"
                                                    : "No ingredients"}
                                            </span>
                                        </span>
                                        {ingredients.length > 0 && (
                                            <span className="meal-row-value">
                                                {mealNumber.format(calories)}{" "}
                                                <span>kcal</span>
                                            </span>
                                        )}
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                </section>
            )}
            {visiblePrevious.length > 0 && (
                <details className="meal-previous">
                    <summary>Previous food versions</summary>
                    <ul className="meal-list">
                        {visiblePrevious.map((food) => foodRow(food, true))}
                    </ul>
                </details>
            )}
            {resultCount === 0 && (
                <p className="meal-empty">
                    {term
                        ? "No foods or recipes match your search."
                        : "Add a food or recipe to start logging meals."}
                </p>
            )}
            {visibleCount < resultCount && (
                <button
                    type="button"
                    onClick={() =>
                        setVisibleCount((count) => count + searchPageSize)
                    }
                >
                    Load more
                </button>
            )}
        </div>
    );
}
