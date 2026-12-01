import { RedisClient } from "apollo-server-cache-redis";

// no connection to a real Redis
jest.mock("ioredis");

import { OptionalRedisCache } from "../src/caching";

describe("OptionalRedisCache", () => {
  const down = () => Promise.reject(new Error("Stream isn't writeable and enableOfflineQueue options is false"));
  const client = {
    mget: jest.fn(down),
    set: jest.fn(down),
    del: jest.fn(down),
    flushdb: jest.fn(down),
    quit: jest.fn(down)
  } as unknown as RedisClient;

  it("treats a failing Redis as a cache miss", async () => {
    const cache = new OptionalRedisCache({ client });
    await expect(cache.get("key")).resolves.toBeUndefined();
    await expect(cache.set("key", "value", { ttl: 10 })).resolves.toBeUndefined();
    await expect(cache.delete("key")).resolves.toBe(false);
  });

  it("does not store a value over the size limit", async () => {
    const set = jest.fn(async () => "OK");
    const cache = new OptionalRedisCache({ client: { ...client, set } as unknown as RedisClient });

    await cache.set("small", "x".repeat(262144), { ttl: 10 });
    expect(set).toHaveBeenCalledTimes(1);
    await cache.set("large", "x".repeat(262145), { ttl: 10 });
    expect(set).toHaveBeenCalledTimes(1);
  });

  it("returns what Redis holds when it is there", async () => {
    const working = {
      ...client,
      mget: jest.fn(async (...keys: string[]) => keys.map(() => "cached"))
    } as unknown as RedisClient;
    await expect(new OptionalRedisCache({ client: working }).get("key")).resolves.toBe("cached");
  });
});
