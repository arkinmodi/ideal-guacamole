import { randomUUID } from "node:crypto";
import { hash } from "@node-rs/argon2";
import { z } from "zod";
import type { Profile } from "../shared/model.ts";
import { storage } from "./db.ts";
import type { Account } from "./storage.ts";

export const usernameSchema = z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9_.-]{1,64}$/);

export const passwordSchema = z.string().min(1).max(256);
const accountSchema = z.object({
    username: usernameSchema,
    password: passwordSchema.min(8),
    first_name: z.string().trim().min(1).max(80),
    last_name: z.string().trim().min(1).max(80),
    calorie_goal: z.int().nonnegative(),
});

/**
 * Hashes password data with the library's default Argon2id algorithm and the
 * app's cost settings.
 */
export function hashPassword(password: string | Buffer) {
    return hash(password, {
        memoryCost: 19456,
        timeCost: 2,
        parallelism: 1,
    });
}

/** Selects the account fields that the API can return to the browser. */
export function publicProfile({
    id,
    first_name,
    last_name,
    calorie_goal,
}: Account): Profile {
    return { id, first_name, last_name, calorie_goal };
}

/**
 * Validates a new account and writes its account and username lookup in one
 * transaction.
 *
 * @param input - Username, plaintext password, and profile details for the new
 * account.
 * @returns The normalized username once both records have been written.
 * @throws If input validation, password hashing, or the account write
 * fails.
 */
export async function provisionAccount(input: z.input<typeof accountSchema>) {
    const account = accountSchema.parse(input);
    const { password, ...fields } = account;
    const id = randomUUID();
    const password_hash = await hashPassword(password);
    await storage.createAccount({ id, ...fields, password_hash });
    return fields.username;
}
