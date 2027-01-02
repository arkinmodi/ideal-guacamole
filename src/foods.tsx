import { useState } from "react";
import { searchFoods, unitLabel } from "../shared/model.ts";
import type { AppState, Food } from "../shared/model.ts";

/**
 * Labels a food version, including versions waiting for a server-assigned
 * number.
 */
export function versionLabel(food: Food) {
    return food.version === null ? "Pending sync" : `Version ${food.version}`;
}

interface FoodPickerProps {
    state: AppState;
    value: string;
    onChange: (value: string) => void;
    label?: string;
}

/** Searches the food catalog and lets users choose a specific food version. */
export function FoodPicker({
    state,
    value,
    onChange,
    label = "Food",
}: FoodPickerProps) {
    const [query, setQuery] = useState("");
    const foods = searchFoods(state, query);
    const results = new Set(foods.map((food) => food.food_id));
    const latest = new Set(
        state.histories.map((history) => history.latest_food_id),
    );
    const term = query.trim().toLowerCase();
    const previous = state.foods.filter(
        (food) =>
            !food.is_hidden &&
            !latest.has(food.id) &&
            [food.name, food.manufacturer, food.notes].some((field) =>
                field.toLowerCase().includes(term),
            ),
    );
    const selected = state.foods.find(
        (food) => food.id === value && !food.is_hidden,
    );
    const keptSelection =
        selected &&
        !results.has(value) &&
        !previous.some((food) => food.id === value);
    return (
        <>
            <label className="meal-field">
                Search foods
                <input
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                />
            </label>
            <label className="meal-field">
                {label}
                <select
                    required
                    value={selected ? value : ""}
                    onChange={(event) => onChange(event.target.value)}
                >
                    <option value="">Choose a food</option>
                    {keptSelection && (
                        <option value={value}>
                            {selected.name} ({versionLabel(selected)})
                        </option>
                    )}
                    <optgroup label="Latest versions">
                        {foods.map((food) => (
                            <option key={food.food_id} value={food.food_id}>
                                {food.name} ({food.calories} kcal /{" "}
                                {food.serving_size}{" "}
                                {unitLabel(
                                    food.serving_size_units,
                                    food.serving_size,
                                )}
                                )
                            </option>
                        ))}
                    </optgroup>
                    {previous.length > 0 && (
                        <optgroup label="Other versions">
                            {previous.map((food) => (
                                <option key={food.id} value={food.id}>
                                    {food.name} ({versionLabel(food)})
                                </option>
                            ))}
                        </optgroup>
                    )}
                </select>
            </label>
        </>
    );
}
