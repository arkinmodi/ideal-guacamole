import type { SyncNotice } from "../shared/api.ts";
import type { RevisionChanges } from "../shared/changes.ts";
import type { AppState, Profile } from "../shared/model.ts";

export interface Account extends Profile {
    username: string;
    password_hash: string;
}

/** Selects the account fields that can be sent to the browser. */
export function publicProfile({
    id,
    first_name,
    last_name,
    calorie_goal,
    nutrient_goals,
}: Account): Profile {
    return {
        id,
        first_name,
        last_name,
        calorie_goal,
        ...(nutrient_goals && { nutrient_goals }),
    };
}

export interface Session {
    id: string;
    user_id: string;
    expires_at: string;
}

export interface DeviceCursor {
    acceptedThrough: number;
    rejected: SyncNotice[];
}

export interface SyncCheckpoint {
    revision: number;
    cursor: DeviceCursor;
}

export interface WorkspaceCommit {
    ownerId: string;
    deviceId: string;
    expectedRevision: number;
    cursor: DeviceCursor;
    before: AppState;
    after: AppState;
}

/** Signals that an account already owns the requested username. */
export class UsernameTakenError extends Error {}

/** Persistence operations used by the API, account CLI, and sync service. */
export interface Storage {
    /** Prepares the store before the API or CLI uses it. */
    initialize(): Promise<void>;
    /** Creates the account and reserves its username atomically. */
    createAccount(account: Account): Promise<void>;
    /** Finds an account by ID. */
    getAccount(id: string): Promise<Account | undefined>;
    /** Resolves a username to its account. */
    findAccountByUsername(username: string): Promise<Account | undefined>;
    /** Retrieves a session. */
    getSession(id: string): Promise<Session | undefined>;
    /** Stores a session. */
    saveSession(session: Session): Promise<void>;
    /** Removes a session. */
    deleteSession(id: string): Promise<void>;
    /** Reads the committed revision and the device's acknowledged sequence. */
    readCheckpoint(
        ownerId: string,
        deviceId: string,
    ): Promise<SyncCheckpoint | null>;
    /** Reads the profile and related rows at the expected revision. */
    readWorkspace(ownerId: string, revision: number): Promise<AppState | null>;
    /** Reads a contiguous revision interval, or returns null when history is unavailable. */
    readChanges(
        ownerId: string,
        since: number,
        through: number,
    ): Promise<RevisionChanges[] | null>;
    /** Commits the changed records and cursor if the expected revision still holds. */
    commitWorkspace(commit: WorkspaceCommit): Promise<boolean>;
}
