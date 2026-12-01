import { gql } from "apollo-server";
import { ApolloServerPluginCacheControl } from "apollo-server-core";
import responseCachePlugin from "apollo-server-plugin-response-cache";
import { request } from "http";
import { AddressInfo } from "net";

// a Redis that accepts everything, so that flushCache can run
jest.mock("ioredis", () =>
  jest.fn(() => ({ on: jest.fn(), flushdb: jest.fn(async () => "OK") }))
);

import { cacheGeneration, flushCache } from "../src/caching";
import { LimitedApolloServer } from "../src/limited-server";

function post(port: number, query: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        method: "POST",
        path: "/",
        headers: { "content-type": "application/json" }
      },
      (res) => {
        let text = "";
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => resolve(text));
      }
    );
    req.on("error", reject);
    req.end(JSON.stringify({ query }));
  });
}

describe("cache generation", () => {
  it("counts every flush", () => {
    const before = cacheGeneration();
    flushCache();
    flushCache();
    expect(cacheGeneration()).toBe(before + 2);
  });

  // the server wired as in index.ts: the generation is read when the request starts and
  // compared when its answer is about to be stored
  describe("with the response cache", () => {
    const stored = new Map<string, string>();
    let height = 1;
    let release: () => void = () => undefined;
    let server: LimitedApolloServer;
    let port: number;

    beforeAll(async () => {
      server = new LimitedApolloServer({
        typeDefs: gql`
          type Query {
            height: Int
            slowHeight: Int
          }
        `,
        resolvers: {
          Query: {
            height: () => height,
            // reads the height at once, answers when released
            slowHeight: () => {
              const read = height;
              return new Promise((resolve) => (release = () => resolve(read)));
            }
          }
        },
        context: () => ({ cacheGeneration: cacheGeneration() }),
        plugins: [
          ApolloServerPluginCacheControl({ defaultMaxAge: 120 }),
          responseCachePlugin({
            cache: {
              get: async (key: string) => stored.get(key),
              set: async (key: string, value: string) => void stored.set(key, value),
              delete: async (key: string) => stored.delete(key)
            },
            shouldWriteToCache: (requestContext) =>
              requestContext.context.cacheGeneration === cacheGeneration()
          })
        ]
      });
      const info = await server.listen({ port: 0, host: "127.0.0.1" });
      port = (info as unknown as AddressInfo).port;
    });

    afterAll(() => server.stop());

    const cached = "{ height }";
    const cachedSlow = "{ slowHeight }";

    it("stores an answer when no flush happened meanwhile", async () => {
      expect(await post(port, cached)).toBe('{"data":{"height":1}}\n');
      expect(stored.size).toBe(1);
    });

    it("does not store the answer of a request that a flush overtook", async () => {
      stored.clear();
      const answer = post(port, cachedSlow);
      await new Promise((resolve) => setTimeout(resolve, 100));

      // a new block: the height changes and the cache is emptied while the request runs
      height = 2;
      flushCache();
      release();

      expect(await answer).toBe('{"data":{"slowHeight":1}}\n');
      expect(stored.size).toBe(0);
    });
  });
});
