import { gql } from "apollo-server";
import { request } from "http";
import { AddressInfo } from "net";
import { queryLengthLimit } from "../src/graphql/query-limits";
import { LimitedApolloServer } from "../src/limited-server";

const MAX_LENGTH = 200;
const MAX_LINES = 10;
const MAX_VARIABLES_LENGTH = 100;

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
      a(x: Int, list: [String!]): Int
    }
    type Mutation {
      m(input: Input!): Int
    }
    input Input {
      id: String!
    }
  `;
  const resolvers = { Query: { a: () => 1 }, Mutation: { m: () => 2 } };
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
      plugins: [queryLengthLimit(MAX_LENGTH, MAX_LINES, MAX_VARIABLES_LENGTH)]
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

  const refusedWith = (message: string) => ({
    errors: [{ message, extensions: { code: "GRAPHQL_VALIDATION_FAILED" } }]
  });
  const answer = async (body: unknown) => {
    const { status, type, text } = await send(port, "POST", "/", JSON.stringify(body));
    expect(type).toMatch(/^application\/json/);
    return { status, body: JSON.parse(text) };
  };

  it("refuses an operation name that is not a string, however deeply nested", async () => {
    const refused = { status: 400, body: refusedWith("operationName must be a string.") };
    expect(await answer({ query: "{ a }", operationName: 7 })).toEqual(refused);
    expect(await answer({ query: "{ a }", operationName: [["x"]] })).toEqual(refused);

    const deep = "[".repeat(120000) + "]".repeat(120000);
    const { status, text } = await send(
      port,
      "POST",
      "/",
      `{"query":"{ a }","operationName":${deep}}`
    );
    expect({ status, body: JSON.parse(text) }).toEqual(refused);

    expect(await answer({ query: "query q { a }", operationName: "q" })).toEqual({
      status: 200,
      body: { data: { a: 1 } }
    });
    expect(await answer({ query: "{ a }", operationName: null })).toMatchObject({ status: 200 });
  });

  it("allows variables of exactly the limit for a query and refuses one character more", async () => {
    const query = "query($list: [String!]) { a(list: $list) }";
    // {"list":["xxx..."]} is 13 characters around the text
    const variables = (length: number) => ({ list: ["x".repeat(length - 13)] });
    expect(JSON.stringify(variables(MAX_VARIABLES_LENGTH))).toHaveLength(MAX_VARIABLES_LENGTH);

    expect(await answer({ query, variables: variables(MAX_VARIABLES_LENGTH) })).toEqual({
      status: 200,
      body: { data: { a: 1 } }
    });
    expect(await answer({ query, variables: variables(MAX_VARIABLES_LENGTH + 1) })).toEqual({
      status: 400,
      body: refusedWith(`The variables are longer than ${MAX_VARIABLES_LENGTH} characters.`)
    });
  });

  it("counts variables the operation does not declare, and ones too deep to write out", async () => {
    const refused = {
      status: 400,
      body: refusedWith(`The variables are longer than ${MAX_VARIABLES_LENGTH} characters.`)
    };
    expect(await answer({ query: "{ a }", variables: { unused: "x".repeat(200) } })).toEqual(
      refused
    );

    const deep = "[".repeat(100000) + "]".repeat(100000);
    const { status, text } = await send(
      port,
      "POST",
      "/",
      `{"query":"{ a }","variables":{"deep":${deep}}}`
    );
    expect({ status, body: JSON.parse(text) }).toEqual(refused);
  });

  it("does not limit the variables of a mutation", async () => {
    const query = "mutation($input: Input!) { m(input: $input) }";
    const variables = { input: { id: "x".repeat(10 * MAX_VARIABLES_LENGTH) } };
    expect(await answer({ query, variables })).toEqual({ status: 200, body: { data: { m: 2 } } });
  });

  it("answers a variable of the wrong type with the first error only, in short", async () => {
    expect(
      await answer({ query: "query($x: Int) { a(x: $x) }", variables: { x: "abc" } })
    ).toEqual({
      status: 400,
      body: refusedWith(
        'Variable "$x" got invalid value "abc"; Int cannot represent non-integer value: "abc"'
      )
    });
    expect(await answer({ query: "query($x: Int!) { a(x: $x) }" })).toEqual({
      status: 400,
      body: refusedWith('Variable "$x" of required type "Int!" was not provided.')
    });

    // an input object with 60 unknown keys of 2000 characters each: graphql-js would report
    // 50 of them, repeating the whole object in each
    const input = Object.fromEntries(
      Array.from({ length: 60 }, (_, i) => [`k${i}`, "\\".repeat(2000)])
    );
    const { status, text } = await send(
      port,
      "POST",
      "/",
      JSON.stringify({
        query: "mutation($input: Input!) { m(input: $input) }",
        variables: { input }
      })
    );
    const body = JSON.parse(text);
    expect(status).toBe(400);
    expect(text.length).toBeLessThan(2000);
    expect(body.errors).toHaveLength(1);
    expect(body.errors[0].message).toHaveLength(500);
    expect(body.errors[0].message).toMatch(/^Variable "\$input" got invalid value \{ k0: "/);
  });

  it("leaves a wrong or missing operation name to graphql-js", async () => {
    const query = "query one { a } query two { a }";
    expect(await answer({ query, operationName: "three" })).toMatchObject({
      status: 400,
      body: { errors: [{ message: 'Unknown operation named "three".' }] }
    });
    expect(await answer({ query, variables: { x: "y".repeat(500) } })).toMatchObject({
      status: 400,
      body: {
        errors: [{ message: "Must provide operation name if query contains multiple operations." }]
      }
    });
    expect(await answer({ query, operationName: "two" })).toEqual({
      status: 200,
      body: { data: { a: 1 } }
    });
  });

  it("keeps answering and leaves no unhandled rejection", async () => {
    const { status } = await send(port, "POST", "/", JSON.stringify({ query: "{ a }" }));
    await new Promise((resolve) => setImmediate(resolve));
    expect(status).toBe(200);
    expect(unhandled).toEqual([]);
  });
});
