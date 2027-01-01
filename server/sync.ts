import { setTimeout } from "node:timers/promises";
import { withConsumedDate } from "../shared/meal-date.ts";
import type {
    SyncCommandsInput,
    SyncPullInput,
    SyncResult,
} from "../shared/api.ts";
import { applyChange, ChangeError } from "../shared/model.ts";
import type { AppState, Profile } from "../shared/model.ts";
import { storage } from "./db.ts";
import type { SyncCheckpoint } from "./storage.ts";
import { syncView } from "./sync-view.ts";

type CursorRequest = Pick<
    SyncPullInput,
    "deviceId" | "confirmedThrough" | "sinceRevision"
>;

/** Reads a consistent checkpoint and retries when a concurrent commit wins. */
async function withCheckpoint<T>(
    ownerId: string,
    request: CursorRequest,
    run: (checkpoint: SyncCheckpoint) => Promise<T | null>,
): Promise<T> {
    for (let attempt = 0; attempt < 6; attempt++) {
        const checkpoint = await storage.readCheckpoint(
            ownerId,
            request.deviceId,
        );
        if (checkpoint) {
            if (
                request.confirmedThrough > checkpoint.cursor.acceptedThrough ||
                (request.sinceRevision !== undefined &&
                    request.sinceRevision > checkpoint.revision)
            ) {
                throw new ChangeError(
                    "This browser's saved sync history is ahead of the server. Local changes are still available.",
                );
            }
            const result = await run(checkpoint);
            if (result !== null) return result;
        }
        await setTimeout(10 * (attempt + 1));
    }
    throw new ChangeError("Another device is syncing. Try again shortly.");
}

/** Applies new device commands in order and records their outcomes with the revision. */
async function commitCommands(
    profile: Profile,
    request: SyncCommandsInput,
    checkpoint: SyncCheckpoint,
) {
    const { revision } = checkpoint;
    const { acceptedThrough } = checkpoint.cursor;
    const pending = request.changes.filter(
        ({ sequence }) => sequence > acceptedThrough,
    );
    if (!pending.length) return true;

    const rows = await storage.readWorkspace(profile.id, revision);
    if (!rows) return null;
    const state: AppState = { profile, ...structuredClone(rows) };
    state.meals = state.meals.map(withConsumedDate);
    let through = acceptedThrough;
    const rejected = checkpoint.cursor.rejected.filter(
        ({ sequence }) => sequence > request.confirmedThrough,
    );
    for (const { sequence, change } of pending) {
        if (sequence <= through) continue;
        if (sequence !== through + 1) {
            throw new ChangeError("Sync received a change out of order.");
        }
        try {
            applyChange(state, change, true);
        } catch (error) {
            if (!(error instanceof ChangeError)) throw error;
            rejected.push({ sequence, message: error.message });
        }
        through = sequence;
    }
    const committed = await storage.commitWorkspace({
        ownerId: profile.id,
        deviceId: request.deviceId,
        expectedRevision: revision,
        cursor: { acceptedThrough: through, rejected },
        before: rows,
        after: state,
    });
    return committed ? true : null;
}

/** Receives outbox commands and leaves their durable outcomes available to pull. */
export async function uploadCommands(
    profile: Profile,
    request: SyncCommandsInput,
) {
    await withCheckpoint(profile.id, request, (checkpoint) =>
        commitCommands(profile, request, checkpoint),
    );
}

/** Reads the requested view and outcomes for the device at the same checkpoint. */
export async function pullUpdates(
    profile: Profile,
    request: SyncPullInput,
): Promise<SyncResult> {
    return withCheckpoint(profile.id, request, async ({ revision, cursor }) => {
        const view = await syncView(profile, request, revision);
        return (
            view && {
                ...view,
                revision,
                through: cursor.acceptedThrough,
                rejected: cursor.rejected.filter(
                    ({ sequence }) => sequence > request.confirmedThrough,
                ),
            }
        );
    });
}
