import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import {
    DeleteCommand,
    PutCommand,
    TransactWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import { UsernameTakenError } from "../storage.ts";
import type { Account, Session, Storage } from "../storage.ts";
import { db, ensureTables, getItem, tables } from "./client.ts";
import { readChanges } from "./change-log.ts";
import { commitWorkspace, readCheckpoint, readWorkspace } from "./workspace.ts";

interface UsernameLookup {
    user_id: string;
}

/** Reserves the username and inserts its account in the same transaction. */
async function createAccount(account: Account) {
    try {
        await db.send(
            new TransactWriteCommand({
                TransactItems: [
                    {
                        Put: {
                            TableName: tables.usernames,
                            Item: {
                                username: account.username,
                                user_id: account.id,
                            },
                            ConditionExpression:
                                "attribute_not_exists(username)",
                        },
                    },
                    {
                        Put: {
                            TableName: tables.users,
                            Item: account,
                            ConditionExpression: "attribute_not_exists(id)",
                        },
                    },
                ],
            }),
        );
    } catch (error) {
        if (
            error instanceof TransactionCanceledException &&
            error.CancellationReasons?.[0]?.Code === "ConditionalCheckFailed"
        ) {
            throw new UsernameTakenError("That username is already in use.");
        }
        throw error;
    }
}

/** Retrieves an account by its immutable ID. */
function getAccount(id: string) {
    return getItem<Account>(tables.users, { id });
}

/** Resolves the unique username lookup to its account. */
async function findAccountByUsername(username: string) {
    const lookup = await getItem<UsernameLookup>(tables.usernames, {
        username,
    });
    return lookup && getAccount(lookup.user_id);
}

/** Retrieves a session by its cookie ID. */
function getSession(id: string) {
    return getItem<Session>(tables.sessions, { id });
}

/** Inserts a newly issued session. */
async function saveSession(session: Session) {
    await db.send(
        new PutCommand({
            TableName: tables.sessions,
            Item: session,
        }),
    );
}

/** Revokes a session by removing its record. */
async function deleteSession(id: string) {
    await db.send(
        new DeleteCommand({
            TableName: tables.sessions,
            Key: { id },
        }),
    );
}

export const dynamoStorage: Storage = {
    initialize: ensureTables,
    createAccount,
    getAccount,
    findAccountByUsername,
    getSession,
    saveSession,
    deleteSession,
    readChanges,
    readCheckpoint,
    readWorkspace,
    commitWorkspace,
};
