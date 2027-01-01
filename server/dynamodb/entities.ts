import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import type {
    QueryCommandInput,
    TransactWriteCommandInput,
} from "@aws-sdk/lib-dynamodb";
import type { WorkspaceChange, WorkspaceRows } from "../../shared/changes.ts";
import { db, tables } from "./client.ts";

export type EntityWrite = NonNullable<
    TransactWriteCommandInput["TransactItems"]
>[number];
type Ingredient = WorkspaceRows["ingredients"][number];

/** Queries all pages for one account in an entity table. */
async function accountRows<Row>(
    table: string,
    ownerId: string,
): Promise<Row[]> {
    let startKey: QueryCommandInput["ExclusiveStartKey"];
    const rows: Row[] = [];
    do {
        const page = await db.send(
            new QueryCommand({
                TableName: table,
                KeyConditionExpression: "user_id = :owner",
                ExpressionAttributeValues: { ":owner": ownerId },
                ConsistentRead: true,
                ExclusiveStartKey: startKey,
            }),
        );
        rows.push(...((page.Items as Row[] | undefined) ?? []));
        startKey = page.LastEvaluatedKey;
    } while (startKey);
    return rows;
}

/** Loads the app's complete set of related records for a single owner. */
export async function readEntityRows(ownerId: string): Promise<WorkspaceRows> {
    const [histories, foods, recipes, ingredientRows, meals] =
        await Promise.all([
            accountRows<WorkspaceRows["histories"][number]>(
                tables.histories,
                ownerId,
            ),
            accountRows<WorkspaceRows["foods"][number]>(tables.foods, ownerId),
            accountRows<WorkspaceRows["recipes"][number]>(
                tables.recipes,
                ownerId,
            ),
            accountRows<Ingredient & { ingredient_key: string }>(
                tables.ingredients,
                ownerId,
            ),
            accountRows<WorkspaceRows["meals"][number]>(tables.meals, ownerId),
        ]);
    return {
        histories,
        foods,
        recipes,
        ingredients: ingredientRows.map(
            ({ ingredient_key: _storageKey, ...row }) => row,
        ),
        meals,
    };
}

/** Converts domain row changes to DynamoDB writes for the owning account. */
export function entityWrites(
    ownerId: string,
    changes: WorkspaceChange[],
): EntityWrite[] {
    return changes.map(({ collection, id, row }) => {
        if (collection === "profile") {
            return {
                Update: {
                    TableName: tables.users,
                    Key: { id: ownerId },
                    UpdateExpression: "SET calorie_goal = :goal",
                    ConditionExpression: "attribute_exists(id)",
                    ExpressionAttributeValues: { ":goal": row.calorie_goal },
                },
            };
        }
        const table = tables[collection];
        const key = {
            user_id: ownerId,
            [collection === "ingredients" ? "ingredient_key" : "id"]: id,
        };
        return row === null
            ? { Delete: { TableName: table, Key: key } }
            : { Put: { TableName: table, Item: { ...row, ...key } } };
    });
}
