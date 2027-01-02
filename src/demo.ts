import {
    applyChange,
    defaultNutrientGoals,
    emptyState,
    operationSchema,
} from "../shared/model.ts";
import type { FoodInput, OperationInput } from "../shared/model.ts";
import { localDate, mealWhen } from "./dates.ts";

/**
 * Builds the initial demo workspace with sample foods, a recipe, and meals for
 * today.
 */
export function createDemo() {
    const state = emptyState({
        id: "a22e9de3-ba5d-47f5-a8a7-47ac2d89f0cb",
        first_name: "Demo",
        last_name: "Guest",
        calorie_goal: 2000,
        ...defaultNutrientGoals,
    });
    const at = new Date().toISOString();
    /**
     * Validates a seed operation and applies it with version numbering enabled.
     */
    const apply = (change: OperationInput) =>
        applyChange(state, operationSchema.parse(change), true);
    /** Creates a sample food and returns its ID for recipes and meal logs. */
    const add = (food: FoodInput) => {
        const id = crypto.randomUUID();
        apply({
            type: "food.create",
            at,
            id,
            history_id: crypto.randomUUID(),
            food,
        });
        return id;
    };

    const oats = add({
        name: "Rolled oats",
        calories: 150,
        serving_size: 40,
        serving_size_units: 0,
        protein: 5,
        dietary_fibre: 4,
    });
    const milk = add({
        name: "Oat milk",
        calories: 120,
        serving_size: 240,
        serving_size_units: 1,
        protein: 3,
    });
    const banana = add({
        name: "Banana",
        calories: 105,
        serving_size: 118,
        serving_size_units: 0,
        potassium: 0.42,
    });
    const apple = add({
        name: "Apple",
        calories: 95,
        serving_size: 182,
        serving_size_units: 0,
        dietary_fibre: 4.4,
    });
    const ingredients = [
        { food_id: oats, quantity: 40 },
        { food_id: milk, quantity: 120 },
        { food_id: banana, quantity: 59 },
    ];
    const recipe = crypto.randomUUID();
    apply({
        type: "recipe.save",
        id: recipe,
        name: "Banana oatmeal",
        create: true,
        ingredients,
    });
    apply({
        type: "recipe.log",
        id: recipe,
        at,
        ingredients,
        ...mealWhen(localDate(), "Breakfast"),
    });
    apply({
        type: "meal.log",
        id: crypto.randomUUID(),
        food_id: apple,
        at,
        quantity_consumed: 182,
        ...mealWhen(localDate(), "Snack"),
    });
    return state;
}
