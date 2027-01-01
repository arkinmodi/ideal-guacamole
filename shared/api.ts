import { z } from "zod";
import type { MealChange, WorkspaceChange } from "./changes.ts";
import { offlineMealDays, weeklyMealDays } from "./meals.ts";
import type { MealUsage } from "./meals.ts";
import { operationSchema } from "./model.ts";
import type { AppState, Meal, Profile } from "./model.ts";

export const syncBatchSize = 40;
const dayMs = 24 * 60 * 60 * 1000;
const mealRange = z.object({ start: z.iso.date(), end: z.iso.date() });

/** Validates an ordered date range bounded by the requested calendar window. */
function boundedMealRange(maxDays: number) {
    return mealRange.refine(({ start, end }) => {
        const span = Date.parse(end) - Date.parse(start);
        return span > 0 && span <= maxDays * dayMs;
    });
}

const syncCursor = z.object({
    ownerId: z.uuid(),
    deviceId: z.uuid(),
    confirmedThrough: z.int().nonnegative(),
});

export const offlineMealRangeSchema = boundedMealRange(offlineMealDays);

export const syncPullInput = syncCursor.extend({
    sinceRevision: z.int().nonnegative().optional(),
    coveredRecentMeals: offlineMealRangeSchema.optional(),
    recentMeals: offlineMealRangeSchema,
    selectedRange: boundedMealRange(weeklyMealDays).optional(),
    selectedSinceRevision: z.int().nonnegative().optional(),
});

export const syncCommandsInput = syncCursor.extend({
    changes: z
        .array(
            z.object({
                sequence: z.int().positive(),
                change: operationSchema,
            }),
        )
        .max(syncBatchSize),
});

export type SyncPullInput = z.output<typeof syncPullInput>;
export type SyncCommandsInput = z.output<typeof syncCommandsInput>;
export type PendingChange = SyncCommandsInput["changes"][number];

export interface SyncNotice {
    sequence: number;
    message: string;
}

interface Acknowledgment {
    selectedMeals?: Meal[];
    revision: number;
    through: number;
    rejected: SyncNotice[];
}

export type SyncResult = Acknowledgment &
    (
        | {
              mode: "snapshot";
              state: AppState;
              mealUsage: MealUsage[];
          }
        | {
              mode: "delta";
              sinceRevision: number;
              changes: WorkspaceChange[];
              mealUsageChanges: MealUsage[];
              selectedChanges?: MealChange[];
          }
    );

export interface AccountProfile extends Profile {
    username: string;
}

export interface ApiRoutes {
    "sign-in": {
        input: { username: string; password: string };
        output: { profile: AccountProfile };
    };
    logout: { input: Record<string, never>; output: Record<string, never> };
    "sync/pull": {
        input: SyncPullInput;
        output: SyncResult & { username: string };
    };
    "sync/commands": {
        input: SyncCommandsInput;
        output: Record<string, never>;
    };
}
