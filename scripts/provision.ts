/**
 * Creates a local account in DynamoDB Local for signing in to the app.
 * Start the DynamoDB Compose service first. The script prompts for a password
 * unless `PROVISION_PASSWORD` is set.
 *
 * @example
 * ```sh
 * npm run provision -- alex "Alex" "Chen" 2000
 * ```
 */
import passwordPrompt from "@inquirer/password";
import { provisionAccount } from "../server/accounts.ts";
import { storage } from "../server/db.ts";
import { UsernameTakenError } from "../server/storage.ts";

const [username, first_name, last_name, goal, ...extra] = process.argv.slice(2);
if (!username || !first_name || !last_name || !goal || extra.length) {
    console.error(
        'Usage: npm run provision -- username "First name" "Last name" 2000',
    );
    process.exit(1);
}

try {
    await storage.initialize();
    const password =
        process.env.PROVISION_PASSWORD ??
        (await passwordPrompt({
            message: "Password (at least 8 characters)",
            mask: "*",
        }));
    const created = await provisionAccount({
        username,
        password,
        first_name,
        last_name,
        calorie_goal: Number(goal),
    });
    console.log(`Created account ${created}.`);
} catch (error) {
    if (error instanceof UsernameTakenError) {
        console.error(error.message);
    } else {
        console.error(
            "Could not provision the account.",
            error instanceof Error ? error.message : String(error),
        );
    }
    process.exitCode = 1;
}
