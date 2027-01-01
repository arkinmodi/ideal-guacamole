import type { SyncNotice } from "../shared/api.ts";
import type { RevisionChanges, WorkspaceRows } from "../shared/changes.ts";
import type { Profile } from "../shared/model.ts";

export interface Account extends Profile {
    username: string;
    password_hash: string;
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
    before: WorkspaceRows;
    after: WorkspaceRows;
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
    /** Reads related rows at the expected revision, or returns null if they changed. */
    readWorkspace(
        ownerId: string,
        revision: number,
    ): Promise<WorkspaceRows | null>;
    /** Reads a contiguous revision interval, or returns null when history is unavailable. */
    readChanges(
        ownerId: string,
        since: number,
        through: number,
    ): Promise<RevisionChanges[] | null>;
    /** Commits the changed records and cursor if the expected revision still holds. */
    commitWorkspace(commit: WorkspaceCommit): Promise<boolean>;
}
