import type { RxCollection, RxDatabase, RxJsonSchema } from "rxdb/plugins/core";
import type { SyncNotice } from "../shared/api.ts";
import type { WorkspaceRows } from "../shared/changes.ts";
import type { MealRange, MealUsage } from "../shared/meals.ts";
import {
    categories,
    nutrientGoalFields,
    nutrients,
    publicProfile,
} from "../shared/model.ts";
import type {
    AppState,
    Food,
    Meal,
    NutrientGoalField,
    Profile,
    Recipe,
    StoredProfile,
} from "../shared/model.ts";
import type { QueuedChange } from "./meal-cache.ts";

export interface WorkspaceMetadata {
    deviceId: string;
    revision: number;
    confirmedThrough: number;
    mealCoverage: MealRange | null;
    notices: SyncNotice[];
}

export interface WorkspaceSnapshot extends WorkspaceMetadata {
    state: AppState;
    mealUsage: MealUsage[];
    pending: QueuedChange[];
}

type WithId<Row> = Row & { id: string };

export interface WorkspaceDocuments {
    profiles: Profile;
    foodhistories: WorkspaceRows["histories"][number];
    foods: Food;
    recipes: Recipe;
    recipeingredients: WithId<WorkspaceRows["ingredients"][number]>;
    meals: Meal;
    mealusage: WithId<MealUsage>;
    outbox: WithId<QueuedChange>;
}

export type CollectionWrites = {
    [Name in keyof WorkspaceDocuments]: {
        put: WorkspaceDocuments[Name][];
        remove: string[];
    };
};

export interface LocalCommit {
    metadata: WorkspaceMetadata;
    writes: CollectionWrites;
}

export interface SyncDocument {
    id: "sync";
    metadata: WorkspaceMetadata | null;
    commit: LocalCommit | null;
}

type Collections = {
    [Name in keyof WorkspaceDocuments]: RxCollection<WorkspaceDocuments[Name]>;
} & {
    syncstate: RxCollection<SyncDocument>;
};

export type WorkspaceStore = RxDatabase<Collections>;

const id = { type: "string", maxLength: 80 } as const;
const text = { type: "string" } as const;
const numeric = { type: "number" } as const;
const goal = {
    type: "integer",
    minimum: 0,
    maximum: Number.MAX_SAFE_INTEGER,
} as const;
const nullableText = { type: ["string", "null"] } as const;
const owned = { id, user_id: text } as const;
const nutrientFields = Object.fromEntries(
    nutrients.map((key) => [key, numeric]),
) as Record<(typeof nutrients)[number], typeof numeric>;
const goalFields = Object.fromEntries(
    nutrientGoalFields.map((field) => [field, goal]),
) as Record<NutrientGoalField, typeof goal>;

/** Builds a collection schema with its own document ID. */
function schema<Row extends { id: string }>(
    properties: RxJsonSchema<Row>["properties"],
    required: RxJsonSchema<Row>["required"],
    version = 0,
): RxJsonSchema<Row> {
    return {
        version,
        primaryKey: "id" as RxJsonSchema<Row>["primaryKey"],
        type: "object",
        properties,
        required,
    };
}

/** Adds the workspace collections and its sync checkpoint. */
export async function addWorkspaceCollections(database: WorkspaceStore) {
    await database.addCollections<Collections>({
        profiles: {
            schema: schema<Profile>(
                {
                    id,
                    first_name: text,
                    last_name: text,
                    calorie_goal: goal,
                    ...goalFields,
                },
                ["id", "first_name", "last_name", "calorie_goal"],
                2,
            ),
            migrationStrategies: {
                /** Preserves the existing profile with nutrient goals unset. */
                1: (profile: StoredProfile) => profile,
                /** Upgrades goals while carrying RxDB's document metadata forward. */
                2: ({ nutrient_goals, ...profile }: StoredProfile) => ({
                    ...profile,
                    ...publicProfile({ ...profile, nutrient_goals }),
                }),
            },
        },
        foodhistories: {
            schema: schema<WorkspaceDocuments["foodhistories"]>(
                {
                    ...owned,
                    latest_food_id: text,
                    last_version: numeric,
                },
                ["id", "user_id", "latest_food_id", "last_version"],
            ),
        },
        foods: {
            schema: schema<Food>(
                {
                    ...owned,
                    history_id: text,
                    version: { type: ["number", "null"] },
                    is_hidden: { type: "boolean" },
                    created_at: text,
                    updated_at: text,
                    name: text,
                    manufacturer: text,
                    notes: text,
                    calories: numeric,
                    serving_size: numeric,
                    serving_size_units: numeric,
                    ...nutrientFields,
                },
                [
                    "id",
                    "user_id",
                    "history_id",
                    "version",
                    "created_at",
                    "updated_at",
                    "name",
                    "manufacturer",
                    "notes",
                    "calories",
                    "serving_size",
                    "serving_size_units",
                    ...nutrients,
                ],
            ),
        },
        recipes: {
            schema: schema<Recipe>(
                {
                    ...owned,
                    name: text,
                    ad_hoc: { type: "boolean" },
                },
                ["id", "user_id", "name"],
            ),
        },
        recipeingredients: {
            schema: schema<WorkspaceDocuments["recipeingredients"]>(
                {
                    ...owned,
                    recipe_id: text,
                    food_id: text,
                    quantity: numeric,
                },
                ["id", "user_id", "recipe_id", "food_id", "quantity"],
            ),
        },
        meals: {
            schema: schema<Meal>(
                {
                    ...owned,
                    food_id: text,
                    recipe_id: nullableText,
                    quantity_consumed: numeric,
                    consumed_on: text,
                    category: { type: "string", enum: [...categories] },
                    created_at: text,
                    updated_at: text,
                },
                [
                    "id",
                    "user_id",
                    "food_id",
                    "recipe_id",
                    "quantity_consumed",
                    "consumed_on",
                    "category",
                    "created_at",
                    "updated_at",
                ],
            ),
        },
        mealusage: {
            schema: schema<WorkspaceDocuments["mealusage"]>(
                {
                    id,
                    foodId: text,
                    recipeId: nullableText,
                    count: numeric,
                },
                ["id", "foodId", "recipeId", "count"],
            ),
        },
        outbox: {
            schema: schema<WorkspaceDocuments["outbox"]>(
                {
                    id,
                    sequence: numeric,
                    change: { type: "object" },
                    mealPatch: { type: "object" },
                },
                ["id", "sequence", "change"],
            ),
        },
        syncstate: {
            schema: schema<SyncDocument>(
                {
                    id,
                    metadata: { type: ["object", "null"] },
                    commit: { type: ["object", "null"] },
                },
                ["id", "metadata", "commit"],
            ),
        },
    });
}
