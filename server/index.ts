import { randomBytes } from "node:crypto";
import { verify } from "@node-rs/argon2";
import express from "express";
import type { CookieOptions, NextFunction, Request, Response } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import {
    hashPassword,
    passwordSchema,
    publicProfile,
    usernameSchema,
} from "./accounts.ts";
import { storage } from "./db.ts";
import type { Session } from "./storage.ts";
import { ChangeError } from "../shared/model.ts";
import { syncCommandsInput, syncPullInput } from "../shared/api.ts";
import type { ApiRoutes } from "../shared/api.ts";
import { pullUpdates, uploadCommands } from "./sync.ts";

type ApiRequest = Request<Record<string, string>, unknown, unknown>;

const origin =
    process.env.LOCAL_TLS_KEY && process.env.LOCAL_TLS_CERT
        ? "https://localhost:5173"
        : "http://localhost:5173";
const cookieName = "guacamole_session";
const cookieOptions: CookieOptions = {
    secure: true,
    httpOnly: true,
    sameSite: "lax",
    path: "/api",
};
const sessionDuration = 7 * 24 * 60 * 60 * 1000;
const loginInput = z.object({
    username: usernameSchema,
    password: passwordSchema,
});
const app = express();

/** Reads the session cookie and returns its ID when the format is valid. */
function sessionId(request: Request): string | null {
    const cookie = request.headers.cookie
        ?.split(";")
        .map((value) => value.trim())
        .find((value) => value.startsWith(`${cookieName}=`));
    const id = cookie?.slice(cookieName.length + 1);
    return id && /^[A-Za-z0-9_-]{43}$/.test(id) ? id : null;
}

/** Deletes the session record when a session ID is present. */
async function removeSession(id: string | null) {
    if (id) await storage.deleteSession(id);
}

app.disable("x-powered-by");
/**
 * Restricts API requests to POSTs from the frontend origin and disables
 * response caching.
 */
app.use("/api", (request, response, next) => {
    response.set("Cache-Control", "no-store");
    if (request.method !== "POST") {
        response.set("Allow", "POST").status(405).json({ error: "Use POST." });
    } else if (request.get("Origin") !== origin) {
        response.status(403).json({
            error: "Request origin is invalid. Open the app at " + origin,
        });
    } else {
        next();
    }
});
app.use(express.json({ limit: "512kb" }));
const signInLimit = rateLimit({
    windowMs: 60_000,
    limit: 15,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many sign-in attempts. Try again in a minute." },
});
const unknownUserHash = await hashPassword(randomBytes(32));

/**
 * Verifies credentials, replaces the current session, and returns the public
 * profile.
 */
app.post("/api/sign-in", signInLimit, async (request: ApiRequest, response) => {
    const input = loginInput.safeParse(request.body);
    if (!input.success) {
        return response
            .status(401)
            .json({ error: "Invalid username or password." });
    }
    const { username, password } = input.data;
    const account = await storage.findAccountByUsername(username);
    const valid = await verify(
        account?.password_hash ?? unknownUserHash,
        password,
    );
    if (!account || !valid) {
        return response
            .status(401)
            .json({ error: "Invalid username or password." });
    }

    await removeSession(sessionId(request));
    const id = randomBytes(32).toString("base64url");
    const expires = new Date(Date.now() + sessionDuration);
    const session: Session = {
        id,
        user_id: account.id,
        expires_at: expires.toISOString(),
    };
    await storage.saveSession(session);
    response.cookie(cookieName, id, { ...cookieOptions, expires }).json({
        profile: { ...publicProfile(account), username: account.username },
    } satisfies ApiRoutes["sign-in"]["output"]);
});

/** Removes the current session and clears its cookie. */
app.post("/api/logout", async (request, response) => {
    await removeSession(sessionId(request));
    response.clearCookie(cookieName, cookieOptions).json({});
});

/** Authenticates the session, validates the body, and checks account ownership. */
async function authorizedSync<Input extends { ownerId: string }>(
    request: ApiRequest,
    response: Response,
    schema: z.ZodType<Input>,
) {
    const id = sessionId(request);
    const session = id && (await storage.getSession(id));
    if (!session || Date.parse(session.expires_at) <= Date.now()) {
        response
            .status(401)
            .json({ error: "Sign in again to sync saved changes." });
        return;
    }
    const input = schema.parse(request.body);
    if (input.ownerId !== session.user_id) {
        response
            .status(401)
            .json({ error: "Sign in to this account to sync saved changes." });
        return;
    }
    const account = await storage.getAccount(session.user_id);
    if (!account) {
        response.status(401).json({ error: "This account is unavailable." });
        return;
    }
    return {
        profile: publicProfile(account),
        username: account.username,
        input,
    };
}

/** Returns committed updates and acknowledged command outcomes for RxDB. */
app.post("/api/sync/pull", async (request: ApiRequest, response) => {
    const sync = await authorizedSync(request, response, syncPullInput);
    if (sync) {
        const updates = await pullUpdates(sync.profile, sync.input);
        response.json({
            ...updates,
            username: sync.username,
        } satisfies ApiRoutes["sync/pull"]["output"]);
    }
});

/** Applies queued application commands in device sequence order. */
app.post("/api/sync/commands", async (request: ApiRequest, response) => {
    const sync = await authorizedSync(request, response, syncCommandsInput);
    if (sync) {
        await uploadCommands(sync.profile, sync.input);
        response.json({});
    }
});

/** Returns a JSON 404 for API requests that reach the end of the route list. */
app.use("/api", (_request, response) => {
    response.status(404).json({ error: "Unknown API route." });
});

/**
 * Maps request and sync errors to JSON responses and logs unexpected failures.
 */
app.use(
    (
        error: unknown,
        _request: Request,
        response: Response,
        _next: NextFunction,
    ) => {
        const type =
            error instanceof Error && "type" in error ? error.type : undefined;
        if (error instanceof z.ZodError || type === "entity.parse.failed") {
            return response.status(400).json({ error: "Invalid request." });
        }
        if (type === "entity.too.large") {
            return response
                .status(413)
                .json({ error: "The request is too large." });
        }
        if (error instanceof ChangeError) {
            return response.status(409).json({ error: error.message });
        }
        console.error(
            error instanceof Error ? `${error.name}: ${error.message}` : error,
        );
        response.status(500).json({ error: "Internal server error." });
    },
);

/**
 * Initializes DynamoDB before starting the API listener and reporting startup
 * failures.
 */
async function main() {
    try {
        await storage.initialize();
    } catch (error) {
        console.error(
            "Could not connect to DynamoDB Local. Start the Compose service first.",
            error instanceof Error ? error.message : String(error),
        );
        process.exitCode = 1;
        return;
    }

    /** Reports whether the HTTP server bound to the local port. */
    app.listen(3001, "127.0.0.1", (error) => {
        if (error) {
            console.error("Could not start the API.", error.message);
            process.exitCode = 1;
            return;
        }
        console.log("API listening on 127.0.0.1:3001");
    });
}

await main();
