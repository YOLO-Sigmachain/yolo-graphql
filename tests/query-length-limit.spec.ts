import { gql } from "apollo-server";
import { request } from "http";
import { AddressInfo } from "net";
import { queryLengthLimit } from "../src/graphql/query-limits";
import { LimitedApolloServer } from "../src/limited-server";

const MAX_LENGTH = 200;
const MAX_LINES = 10;

function send(
  port: number,
  method: "GET" | "POST",
  path: string,
  body?: string
): Promise<{ status: number; type: string; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        method,
        path,
        headers: { "content-type": "application/json", "apollo-require-preflight": "true" }
      },
      (res) => {
        let text = "";
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, type: String(res.headers["content-type"]), text })
        );
      }
    );
    req.on("error", reject);
    req.end(body);
  });
}

// `{ a }` padded with spaces to exactly `length` characters
function queryOf(length: number) {
  return "{ a" + " ".repeat(length - 4) + "}";
}

describe("queryLengthLimit", () => {
  const typeDefs = gql`
    type Query {
      a: Int
    }
  `;
  const resolvers = { Query: { a: () => 1 } };
  const refused = {
    errors: [
      {
        message: `The query is longer than ${MAX_LENGTH} characters.`,
        extensions: { code: "GRAPHQL_VALIDATION_FAILED" }
      }
    ]
  };
  let server: LimitedApolloServer;
  let port: number;
  let unhandled: unknown[];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);

  beforeAll(async () => {
    unhandled = [];
    process.on("unhandledRejection", onUnhandled);
    server = new LimitedApolloServer({
      typeDefs,
      resolvers,
      csrfPrevention: true,
      plugins: [queryLengthLimit(MAX_LENGTH, MAX_LINES)]
    });
    const info = await server.listen({ port: 0, host: "127.0.0.1" });
    port = (info as unknown as AddressInfo).port;
  });

  afterAll(async () => {
    await server.stop();
    process.off("unhandledRejection", onUnhandled);
  });

  it("answers a query of exactly the limit", async () => {
    const post = await send(port, "POST", "/", JSON.stringify({ query: queryOf(MAX_LENGTH) }));
    expect(post).toMatchObject({ status: 200, text: '{"data":{"a":1}}\n' });

    const get = await send(port, "GET", `/?query=${encodeURIComponent(queryOf(MAX_LENGTH))}`);
    expect(get).toMatchObject({ status: 200, text: '{"data":{"a":1}}\n' });
  });

  it("refuses a longer query sent by POST with a 400 JSON answer", async () => {
    const { status, type, text } = await send(
      port,
      "POST",
      "/",
      JSON.stringify({ query: queryOf(MAX_LENGTH + 1) })
    );
    expect(status).toBe(400);
    expect(type).toMatch(/^application\/json/);
    expect(JSON.parse(text)).toEqual(refused);
  });

  it("refuses a longer query sent by GET with a 400 JSON answer", async () => {
    const { status, type, text } = await send(
      port,
      "GET",
      `/?query=${encodeURIComponent(queryOf(MAX_LENGTH + 1))}`
    );
    expect(status).toBe(400);
    expect(type).toMatch(/^application\/json/);
    expect(JSON.parse(text)).toEqual(refused);
  });

  it("refuses before parsing", async () => {
    const { status, text } = await send(
      port,
      "POST",
      "/",
      JSON.stringify({ query: "{ a " + "{".repeat(MAX_LENGTH) })
    );
    expect(status).toBe(400);
    expect(JSON.parse(text)).toEqual(refused);
  });

  it("answers a query of exactly the limit of line breaks, however they are written", async () => {
    for (const lineBreak of ["\n", "\r\n", "\r"]) {
      const query = "{" + lineBreak.repeat(MAX_LINES) + "a }";
      const post = await send(port, "POST", "/", JSON.stringify({ query }));
      expect(post).toMatchObject({ status: 200, text: '{"data":{"a":1}}\n' });
    }
  });

  it("refuses one more line break with a 400 JSON answer, before parsing", async () => {
    const tooManyLines = {
      errors: [
        {
          message: `The query has more than ${MAX_LINES} line breaks.`,
          extensions: { code: "GRAPHQL_VALIDATION_FAILED" }
        }
      ]
    };

    for (const lineBreak of ["\n", "\r\n", "\r"]) {
      const query = "{" + lineBreak.repeat(MAX_LINES + 1) + "a }";
      const post = await send(port, "POST", "/", JSON.stringify({ query }));
      expect(post.status).toBe(400);
      expect(post.type).toMatch(/^application\/json/);
      expect(JSON.parse(post.text)).toEqual(tooManyLines);

      const get = await send(port, "GET", `/?query=${encodeURIComponent(query)}`);
      expect(get.status).toBe(400);
      expect(JSON.parse(get.text)).toEqual(tooManyLines);
    }

    const unparsable = "{ a {" + "\n".repeat(MAX_LINES + 1);
    const { text } = await send(port, "POST", "/", JSON.stringify({ query: unparsable }));
    expect(JSON.parse(text)).toEqual(tooManyLines);
  });

  it("keeps answering and leaves no unhandled rejection", async () => {
    const { status } = await send(port, "POST", "/", JSON.stringify({ query: "{ a }" }));
    await new Promise((resolve) => setImmediate(resolve));
    expect(status).toBe(200);
    expect(unhandled).toEqual([]);
  });
});
