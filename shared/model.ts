import { v5 as uuidV5 } from "uuid";
import { z } from "zod";

export const categories = ["Breakfast", "Lunch", "Dinner", "Snack"] as const;
export const units = { 0: "g", 1: "mL", 2: "serving" };
export const servingUnitSchema = z.union([
    z.literal(0),
    z.literal(1),
    z.literal(2),
]);
export const calorieGoalSchema = z.int().nonnegative();

/** Labels a quantity in its food's unit, pluralizing counted servings. */
export function unitLabel(unit: keyof typeof units, quantity?: number): string {
    return unit === 2 && quantity !== 1 ? "servings" : units[unit];
}
export const nutrients = [
    "fat",
    "saturated_fat",
    "trans_fat",
    "carbohydrate",
    "dietary_fibre",
    "soluble_fibre",
    "insoluble_fibre",
    "sugar",
    "protein",
    "cholesterol",
    "sodium",
    "potassium",
    "calcium",
    "iron",
    "vitamin_a",
    "vitamin_c",
    "vitamin_d",
    "vitamin_e",
    "vitamin_k",
    "vitamin_b1",
    "vitamin_b2",
    "vitamin_b3",
    "vitamin_b5",
    "vitamin_b6",
    "vitamin_b7",
    "vitamin_b9",
    "vitamin_b12",
    "choline",
    "phosphorus",
    "iodide",
    "zinc",
    "selenium",
    "copper",
    "magnesium",
    "manganese",
    "chromium",
    "molybdenum",
    "chloride",
    "caffeine",
    "taurine",
] as const;

export type Category = (typeof categories)[number];
export type Nutrient = (typeof nutrients)[number];
export type NutrientGoalField = `${Nutrient}_goal`;
/** Optional daily targets in whole nanograms. Missing and zero goals are unset. */
export type NutrientGoals = Partial<Record<NutrientGoalField, number>>;
export const nanogramsPerGram = 1_000_000_000;

/** Names the profile's integer field for a nutrient's daily target. */
export function nutrientGoalField(nutrient: Nutrient): NutrientGoalField {
    return `${nutrient}_goal`;
}

export const nutrientGoalFields = nutrients.map(nutrientGoalField);

const id = z.uuid();
const timestamp = z.iso.datetime();
// Keep persisted numbers within the DynamoDB client's supported range.
const minPositiveAmount = 1e-130;
const boundedAmount = z.number().max(Number.MAX_SAFE_INTEGER);
const quantity = boundedAmount
    .nonnegative()
    .refine((value) => value === 0 || value >= minPositiveAmount, {
        error: "Amount is too small.",
    });
const legacyNutrientGoalsSchema = z.partialRecord(z.enum(nutrients), quantity);
const nutrientGoalSchema = z.int().nonnegative().optional();
const goalProperties = Object.fromEntries(
    nutrientGoalFields.map((field) => [field, nutrientGoalSchema]),
) as Record<NutrientGoalField, typeof nutrientGoalSchema>;
type StoredNutrientGoals = NutrientGoals & {
    nutrient_goals?: z.output<typeof legacyNutrientGoalsSchema>;
};

/** Reads integer goals, converting goals saved in grams by the earlier format. */
function readNutrientGoals(source: StoredNutrientGoals): NutrientGoals {
    const goals: NutrientGoals = {};
    for (const nutrient of nutrients) {
        const field = nutrientGoalField(nutrient);
        const goal = source[field];
        const legacyGrams = source.nutrient_goals?.[nutrient];
        if (goal !== undefined) {
            goals[field] = goal;
        } else if (legacyGrams !== undefined) {
            goals[field] =
                legacyGrams === 0
                    ? 0
                    : Math.min(
                          Number.MAX_SAFE_INTEGER,
                          Math.max(
                              1,
                              Math.round(legacyGrams * nanogramsPerGram),
                          ),
                      );
        }
    }
    return goals;
}

const name = z.string().trim().min(1).max(120);
export const categorySchema = z.enum(categories);
const dateAndCategory = {
    consumed_on: z.iso.date(),
    category: categorySchema,
};
const ingredient = z.object({ food_id: id, quantity });
const foodFields = z.object({
    name,
    manufacturer: z.string().trim().max(120).default(""),
    notes: z.string().trim().max(1000).default(""),
    calories: z.int().nonnegative(),
    serving_size: boundedAmount.min(minPositiveAmount),
    serving_size_units: servingUnitSchema,
    ...(Object.fromEntries(
        nutrients.map((field) => [field, quantity.default(0)]),
    ) as Record<Nutrient, z.ZodDefault<z.ZodNumber>>),
});
const quickMealFoodFields = foodFields.omit({
    serving_size: true,
    serving_size_units: true,
});

export const operationSchema = z.discriminatedUnion("type", [
    z.object({
        type: z.literal("profile.set-calorie-goal"),
        calorie_goal: calorieGoalSchema,
    }),
    z.object({
        type: z.literal("profile.set-goals"),
        calorie_goal: calorieGoalSchema.optional(),
        ...goalProperties,
        // Pending offline edits may still carry the previous gram values.
        nutrient_goals: legacyNutrientGoalsSchema.optional(),
    }),
    z.object({
        type: z.literal("food.create"),
        at: timestamp,
        id,
        history_id: id,
        food: foodFields,
    }),
    z.object({
        type: z.literal("food.revise"),
        at: timestamp,
        id,
        history_id: id,
        food: foodFields,
    }),
    z.object({
        type: z.literal("food.edit"),
        at: timestamp,
        id,
        food: foodFields,
    }),
    z.object({
        type: z.literal("food.delete"),
        id,
        confirmed_meals: z.int().min(0),
    }),
    z.object({
        type: z.literal("recipe.save"),
        id,
        name,
        create: z.boolean(),
        ingredients: z.array(ingredient).max(100),
    }),
    z.object({
        type: z.literal("recipe.once"),
        id,
        name,
        at: timestamp,
        ingredients: z.array(ingredient).min(1).max(100),
        ...dateAndCategory,
    }),
    z.object({
        type: z.literal("recipe.delete"),
        id,
        confirmed_meals: z.int().min(0),
    }),
    z.object({
        type: z.literal("meal.log"),
        at: timestamp,
        id,
        food_id: id,
        quantity_consumed: quantity,
        ...dateAndCategory,
    }),
    z.object({
        type: z.literal("meal.quick-log"),
        at: timestamp,
        id,
        food_id: id,
        history_id: id,
        food: quickMealFoodFields,
        ...dateAndCategory,
    }),
    z.object({
        type: z.literal("recipe.log"),
        at: timestamp,
        id,
        ingredients: z.array(ingredient).min(1).max(100),
        ...dateAndCategory,
    }),
    z.object({
        type: z.literal("meal.edit"),
        at: timestamp,
        id,
        quantity_consumed: quantity,
        ...dateAndCategory,
    }),
    z.object({
        type: z.literal("meal.quick-edit"),
        at: timestamp,
        id,
        food: quickMealFoodFields,
        ...dateAndCategory,
    }),
    z.object({
        type: z.literal("group.move"),
        at: timestamp,
        id,
        from_consumed_on: z.iso.date(),
        from_category: categorySchema,
        ...dateAndCategory,
    }),
    z.object({ type: z.literal("meal.delete"), id }),
]);

export type Operation = z.output<typeof operationSchema>;
export type OperationInput = z.input<typeof operationSchema>;
export type FoodInput = z.input<typeof foodFields>;
export type QuickMealFoodInput = z.input<typeof quickMealFoodFields>;
export type Ingredient = z.output<typeof ingredient>;

export interface Profile extends NutrientGoals {
    id: string;
    first_name: string;
    last_name: string;
    calorie_goal: number;
}

export type StoredProfile = Profile & StoredNutrientGoals;

/** Selects the public fields and upgrades goal values from older profiles. */
export function publicProfile(profile: StoredProfile): Profile {
    const { id, first_name, last_name, calorie_goal } = profile;
    return {
        id,
        first_name,
        last_name,
        calorie_goal,
        ...readNutrientGoals(profile),
    };
}

interface OwnedRecord {
    id: string;
    user_id: string;
}

interface FoodHistory extends OwnedRecord {
    latest_food_id: string;
    last_version: number;
}

export interface Food extends OwnedRecord, z.output<typeof foodFields> {
    history_id: string;
    version: number | null;
    is_hidden?: boolean;
    created_at: string;
    updated_at: string;
}

export interface Recipe extends OwnedRecord {
    name: string;
    ad_hoc?: boolean;
}

interface RecipeIngredient extends Ingredient {
    user_id: string;
    recipe_id: string;
}

export interface MealDate {
    category: Category;
    consumed_on: string;
}

export interface Meal extends OwnedRecord, MealDate {
    food_id: string;
    recipe_id: string | null;
    quantity_consumed: number;
    created_at: string;
    updated_at: string;
}

export interface AppState {
    profile: Profile;
    histories: FoodHistory[];
    foods: Food[];
    recipes: Recipe[];
    ingredients: RecipeIngredient[];
    meals: Meal[];
}

/**
 * Creates a workspace for the given profile with empty food, recipe, and meal
 * collections.
 */
export function emptyState(profile: Profile): AppState {
    return {
        profile,
        histories: [],
        foods: [],
        recipes: [],
        ingredients: [],
        meals: [],
    };
}

/** Reports a change that conflicts with the current workspace state. */
export class ChangeError extends Error {}

/**
 * Finds a record by ID and uses its label in the error message.
 *
 * @throws {@link ChangeError} if the record is missing.
 */
function requireRecord<T extends { id: string }>(
    records: T[],
    id: string,
    label: string,
): T {
    const record = records.find((candidate) => candidate.id === id);
    if (!record) throw new ChangeError(`${label} is no longer available.`);
    return record;
}

/** Finds a food that can be used in the reusable catalog. */
function requireCatalogFood(foods: Food[], id: string, label: string) {
    const food = requireRecord(foods, id, label);
    if (food.is_hidden)
        throw new ChangeError(`${label} is no longer available.`);
    return food;
}

/**
 * Checks that every ingredient refers to an existing food and that each food
 * appears once.
 *
 * @throws {@link ChangeError} if a food is missing or repeated.
 */
function uniqueIngredients(ingredients: Ingredient[], foods: Food[]) {
    const seen = new Set<string>();
    for (const { food_id } of ingredients) {
        requireCatalogFood(foods, food_id, "An ingredient");
        if (seen.has(food_id))
            throw new ChangeError("Choose each ingredient once.");
        seen.add(food_id);
    }
}

/**
 * Generates a stable meal ID for a food in one account, day, category, and
 * recipe.
 */
function recipeMealId(
    owner: string,
    date: string,
    category: Category,
    recipeId: string,
    foodId: string,
) {
    const key = JSON.stringify([owner, date, category, recipeId, foodId]);
    return uuidV5(key, "359ff3c0-8225-4809-8478-a3fe64f97efd");
}

/**
 * Checks whether a meal belongs to the recipe group for this day and category.
 */
function inGroup(meal: Meal, id: string, date: string, category: Category) {
    return (
        meal.recipe_id === id &&
        meal.consumed_on === date &&
        meal.category === category
    );
}

/**
 * Copies a change's calendar date and category alongside its update timestamp.
 */
function mealDate(change: MealDate & { at: string }) {
    return {
        category: change.category,
        consumed_on: change.consumed_on,
        updated_at: change.at,
    };
}

/**
 * Inserts recipe ingredients as meal rows or updates the quantities on matching
 * rows.
 */
function logRecipe(
    state: AppState,
    change: Extract<Operation, { type: "recipe.log" | "recipe.once" }>,
) {
    for (const { food_id, quantity } of change.ingredients) {
        const id = recipeMealId(
            state.profile.id,
            change.consumed_on,
            change.category,
            change.id,
            food_id,
        );
        const existing = state.meals.find((meal) => meal.id === id);
        if (existing) {
            existing.quantity_consumed = quantity;
            existing.updated_at = change.at;
        } else {
            state.meals.push({
                id,
                user_id: state.profile.id,
                food_id,
                recipe_id: change.id,
                quantity_consumed: quantity,
                created_at: change.at,
                ...mealDate(change),
            });
        }
    }
}

/** Adds a food version, creating its history when requested. */
function addFoodVersion(
    state: AppState,
    change: Extract<Operation, { type: "food.create" | "food.revise" }>,
    assignVersions: boolean,
    isHidden = false,
) {
    const { id, history_id, food, at } = change;
    const user_id = state.profile.id;
    if (state.foods.some((row) => row.id === id)) {
        throw new ChangeError("This food version already exists.");
    }

    let history: FoodHistory;
    if (change.type === "food.create") {
        if (state.histories.some((row) => row.id === history_id)) {
            throw new ChangeError("This food history already exists.");
        }
        history = {
            id: history_id,
            user_id,
            latest_food_id: id,
            last_version: 0,
        };
        state.histories.push(history);
    } else {
        history = requireRecord(
            state.histories,
            history_id,
            "This food history",
        );
        requireCatalogFood(state.foods, history.latest_food_id, "This food");
    }

    let version: number | null = null;
    if (assignVersions) {
        version = ++history.last_version;
        history.latest_food_id = id;
    }
    state.foods.push({
        ...food,
        id,
        user_id,
        history_id,
        version,
        ...(isHidden ? { is_hidden: true } : {}),
        created_at: at,
        updated_at: at,
    });
}

/**
 * Applies a validated operation to the workspace in place.
 *
 * @param state - Workspace to update.
 * @param change - Validated operation to apply.
 * @param assignVersions - Assigns food version numbers when `true`. The server
 * and standalone demo use this mode while the signed-in browser waits for sync.
 * @throws {@link ChangeError} if the operation conflicts with the workspace
 * state.
 */
export function applyChange(
    state: AppState,
    change: Operation,
    assignVersions: boolean,
) {
    const user_id = state.profile.id;
    switch (change.type) {
        case "profile.set-calorie-goal":
        case "profile.set-goals": {
            state.profile = {
                ...state.profile,
                calorie_goal: change.calorie_goal ?? state.profile.calorie_goal,
                ...(change.type === "profile.set-goals"
                    ? readNutrientGoals(change)
                    : {}),
            };
            break;
        }
        case "food.create":
        case "food.revise":
            addFoodVersion(state, change, assignVersions);
            break;
        case "food.edit": {
            const food = requireCatalogFood(
                state.foods,
                change.id,
                "This food version",
            );
            Object.assign(food, change.food, { updated_at: change.at });
            break;
        }
        case "food.delete": {
            const food = requireCatalogFood(
                state.foods,
                change.id,
                "This food version",
            );
            const history = requireRecord(
                state.histories,
                food.history_id,
                "This food history",
            );
            const affected = state.meals.filter(
                (meal) => meal.food_id === food.id,
            );
            if (affected.length > change.confirmed_meals) {
                throw new ChangeError(
                    "More meals use this food now. Review them before deleting it.",
                );
            }

            state.foods = state.foods.filter((row) => row.id !== food.id);
            state.meals = state.meals.filter(
                (meal) => meal.food_id !== food.id,
            );
            state.ingredients = state.ingredients.filter(
                (row) => row.food_id !== food.id,
            );
            if (history.latest_food_id === food.id) {
                const remaining = state.foods.filter(
                    (row) => row.history_id === history.id,
                );
                const latest = remaining.reduce<Food | null>(
                    (best, row) =>
                        !best || (row.version ?? 0) >= (best.version ?? 0)
                            ? row
                            : best,
                    null,
                );
                if (latest) history.latest_food_id = latest.id;
                else
                    state.histories = state.histories.filter(
                        (row) => row.id !== history.id,
                    );
            }
            break;
        }
        case "recipe.save": {
            uniqueIngredients(change.ingredients, state.foods);
            if (change.create) {
                if (state.recipes.some((recipe) => recipe.id === change.id)) {
                    throw new ChangeError("This recipe already exists.");
                }
                state.recipes.push({
                    id: change.id,
                    user_id,
                    name: change.name,
                });
            } else {
                requireRecord(state.recipes, change.id, "This recipe").name =
                    change.name;
            }
            state.ingredients = state.ingredients.filter(
                (row) => row.recipe_id !== change.id,
            );
            for (const row of change.ingredients) {
                state.ingredients.push({
                    ...row,
                    user_id,
                    recipe_id: change.id,
                });
            }
            break;
        }
        case "recipe.delete": {
            requireRecord(state.recipes, change.id, "This recipe");
            const affected = state.meals.filter(
                (meal) => meal.recipe_id === change.id,
            );
            if (affected.length > change.confirmed_meals) {
                throw new ChangeError(
                    "This recipe has more logged meals now. Review them before deleting it.",
                );
            }
            state.recipes = state.recipes.filter((row) => row.id !== change.id);
            state.ingredients = state.ingredients.filter(
                (row) => row.recipe_id !== change.id,
            );
            for (const meal of affected) meal.recipe_id = null;
            break;
        }
        case "recipe.once": {
            uniqueIngredients(change.ingredients, state.foods);
            if (state.recipes.some((recipe) => recipe.id === change.id)) {
                throw new ChangeError("This recipe already exists.");
            }
            state.recipes.push({
                id: change.id,
                user_id,
                name: change.name,
                ad_hoc: true,
            });
            for (const row of change.ingredients) {
                state.ingredients.push({
                    ...row,
                    user_id,
                    recipe_id: change.id,
                });
            }
            logRecipe(state, change);
            break;
        }
        case "meal.log":
        case "meal.quick-log": {
            if (state.meals.some((meal) => meal.id === change.id)) {
                throw new ChangeError("This meal already exists.");
            }
            if (change.type === "meal.quick-log") {
                addFoodVersion(
                    state,
                    {
                        type: "food.create",
                        id: change.food_id,
                        history_id: change.history_id,
                        at: change.at,
                        food: {
                            ...change.food,
                            serving_size: 1,
                            serving_size_units: 2,
                        },
                    },
                    assignVersions,
                    true,
                );
            } else {
                requireCatalogFood(state.foods, change.food_id, "This food");
            }
            state.meals.push({
                id: change.id,
                user_id,
                food_id: change.food_id,
                recipe_id: null,
                quantity_consumed:
                    change.type === "meal.quick-log"
                        ? 1
                        : change.quantity_consumed,
                created_at: change.at,
                ...mealDate(change),
            });
            break;
        }
        case "recipe.log": {
            requireRecord(state.recipes, change.id, "This recipe");
            uniqueIngredients(change.ingredients, state.foods);
            logRecipe(state, change);
            break;
        }
        case "meal.edit": {
            const meal = requireRecord(state.meals, change.id, "This meal");
            requireCatalogFood(state.foods, meal.food_id, "This food");
            const date = change.consumed_on;
            if (
                meal.recipe_id &&
                (meal.consumed_on !== date || meal.category !== change.category)
            ) {
                const { recipe_id, food_id } = meal;
                const id = recipeMealId(
                    user_id,
                    date,
                    change.category,
                    recipe_id,
                    food_id,
                );
                if (state.meals.some((row) => row.id === id)) {
                    throw new ChangeError(
                        "This ingredient is already logged for that recipe on the destination day and category.",
                    );
                }
                meal.id = id;
            }
            Object.assign(meal, mealDate(change), {
                quantity_consumed: change.quantity_consumed,
            });
            break;
        }
        case "meal.quick-edit": {
            const meal = requireRecord(state.meals, change.id, "This meal");
            const food = requireRecord(state.foods, meal.food_id, "This food");
            if (!food.is_hidden) {
                throw new ChangeError("This meal is not a Quick Meal.");
            }
            Object.assign(food, change.food, { updated_at: change.at });
            Object.assign(meal, mealDate(change));
            break;
        }
        case "group.move": {
            const {
                id,
                from_consumed_on,
                from_category,
                consumed_on,
                category,
            } = change;
            const group = state.meals.filter((meal) =>
                inGroup(meal, id, from_consumed_on, from_category),
            );
            if (!group.length)
                throw new ChangeError(
                    "This logged recipe is no longer available.",
                );
            if (
                from_consumed_on !== consumed_on ||
                from_category !== category
            ) {
                if (
                    state.meals.some(
                        (meal) =>
                            !group.includes(meal) &&
                            inGroup(meal, id, consumed_on, category),
                    )
                ) {
                    throw new ChangeError(
                        "This recipe is already logged on the destination day for that category.",
                    );
                }
            }
            for (const meal of group) {
                Object.assign(meal, mealDate(change), {
                    id: recipeMealId(
                        user_id,
                        consumed_on,
                        category,
                        id,
                        meal.food_id,
                    ),
                });
            }
            break;
        }
        case "meal.delete": {
            const meal = state.meals.find((row) => row.id === change.id);
            const food =
                meal && state.foods.find((row) => row.id === meal.food_id);
            if (food?.is_hidden) {
                state.foods = state.foods.filter((row) => row.id !== food.id);
                state.histories = state.histories.filter(
                    (row) => row.id !== food.history_id,
                );
            }
            state.meals = state.meals.filter((meal) => meal.id !== change.id);
            break;
        }
        default:
            throw new Error("Unknown change.");
    }
}

/**
 * Searches the latest food versions by name, manufacturer, or notes.
 *
 * @param state - Workspace whose foods to search.
 * @param query - Case-insensitive substring to match. An empty query matches
 * all latest versions.
 * @returns Matching foods in name order with the fields needed for selection.
 */
export function searchFoods(state: AppState, query: string) {
    const term = query.trim().toLowerCase();
    const latest = new Set(state.histories.map((row) => row.latest_food_id));
    return state.foods
        .filter(
            (food) =>
                !food.is_hidden &&
                latest.has(food.id) &&
                [food.name, food.manufacturer, food.notes].some((value) =>
                    value.toLowerCase().includes(term),
                ),
        )
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((food) => ({
            food_id: food.id,
            name: food.name,
            calories: food.calories,
            serving_size: food.serving_size,
            serving_size_units: food.serving_size_units,
        }));
}

/**
 * Calculates calories for the logged quantity using the food's serving size.
 */
export function mealCalories(
    meal: Pick<Meal, "quantity_consumed">,
    food: Food,
) {
    return (food.calories / food.serving_size) * meal.quantity_consumed;
}
