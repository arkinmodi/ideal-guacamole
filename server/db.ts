import { dynamoStorage } from "./dynamodb/storage.ts";
import type { Storage } from "./storage.ts";

export const storage: Storage = dynamoStorage;
