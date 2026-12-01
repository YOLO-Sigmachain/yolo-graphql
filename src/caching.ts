import { BaseRedisCache, RedisClient } from "apollo-server-cache-redis";
import Redis from "ioredis";
import { MAX_CACHED_VALUE_LENGTH } from "./consts";
import { errorText, removeUndefined } from "./utils";

const { REDIS_HOST, REDIS_PORT, REDIS_USER_NAME, REDIS_USER_PWD } = process.env;

// The cache is optional: while Redis is away, commands fail at once instead of waiting
// in a queue, requests are answered from the database, and the client reconnects by itself.
const client = new Redis(
  removeUndefined({
    host: REDIS_HOST || "localhost",
    port: REDIS_PORT ? Number.parseInt(REDIS_PORT, 10) : 6379,
    username: REDIS_USER_NAME,
    password: REDIS_USER_PWD,
    name: "ergo-graphql",
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    commandTimeout: 1000
  })
);

export const redisClient = client as RedisClient;

let cacheDown = false;
let flushPending = false;
let generation = 0;

client.on("error", (e: Error) => {
  if (!cacheDown) {
    cacheDown = true;
    console.error(`Cache unavailable, answering without it: ${errorText(e)}`);
  }
});

client.on("ready", () => {
  if (cacheDown) {
    cacheDown = false;
    console.log("Cache available again");
  }

  if (flushPending) {
    flushCache();
  }
});

/**
 * How often the cache has been emptied. A request that started before the last time must
 * not store its answer: it may have read the state before the new block.
 */
export function cacheGeneration(): number {
  return generation;
}

/** Empties the cache. When Redis is away, it is emptied again once it is back. */
export function flushCache(): void {
  generation += 1;
  flushPending = false;
  redisClient.flushdb().catch((e: Error) => {
    flushPending = true;
    console.error(`Cache flush failed: ${errorText(e)}`);
  });
}

/** A response cache whose failures count as cache misses, so a Redis outage never fails a request. */
export class OptionalRedisCache extends BaseRedisCache {
  override async get(key: string): Promise<string | undefined> {
    try {
      return await super.get(key);
    } catch {
      return undefined;
    }
  }

  override async set(key: string, value: string, options?: Parameters<BaseRedisCache["set"]>[2]) {
    // a few dozen answers of several megabytes would push everything else out of the cache
    if (value.length > MAX_CACHED_VALUE_LENGTH) {
      return;
    }

    try {
      await super.set(key, value, options);
    } catch {
      // not cached
    }
  }

  override async delete(key: string): Promise<boolean> {
    try {
      return await super.delete(key);
    } catch {
      return false;
    }
  }
}
