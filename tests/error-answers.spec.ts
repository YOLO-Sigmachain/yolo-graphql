import { gql } from "apollo-server";
import { request } from "http";
import { AddressInfo } from "net";
import {
  formatError,
  INTERNAL_ERROR_MESSAGE,
  UNPARSABLE_MESSAGE
} from "../src/graphql/format-error";
import { LimitedApolloServer } from "../src/limited-server";

function post(port: number, body: string): Promise<{ status: number; text: string }> {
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
        res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
      }
    );
    req.on("error", reject);
    req.end(body);
  });
}

// error answers of a whole server, for requests that fail outside the resolvers
describe("error answers", () => {
  const typeDefs = gql`
    type Query {
      a(x: [String!]): Int
    }
  `;
  const resolvers = { Query: { a: () => 1 } };
  let server: LimitedApolloServer;
  let port: number;
  let logged: string[];

  const answer = async (body: string) => {
    const { status, text } = await post(port, body);
    return { status, errors: JSON.parse(text).errors };
  };

  beforeAll(async () => {
    server = new LimitedApolloServer({
      typeDefs,
      resolvers,
      formatError,
      allowBatchedHttpRequests: false,
      // reads the variables before execution, as a response cache does to build its key
      plugins: [
        {
          async requestDidStart() {
            return {
              async responseForOperation({ request }) {
                JSON.stringify(request.variables);
                return null;
              }
            };
          }
        }
      ]
    });
    const info = await server.listen({ port: 0, host: "127.0.0.1" });
    port = (info as unknown as AddressInfo).port;
  });

  afterAll(() => server.stop());

  beforeEach(() => {
    logged = [];
    jest.spyOn(console, "error").mockImplementation((line) => logged.push(String(line)));
  });
  afterEach(() => jest.restoreAllMocks());

  it("answers deeply nested variables with the generic message and one log line", async () => {
    const depth = 400000;
    const body =
      '{"query":"query($x:[String!]){ a(x:$x) }","variables":{"x":' +
      "[".repeat(depth) +
      "]".repeat(depth) +
      "}}";

    expect(await answer(body)).toEqual({
      status: 500,
      errors: [{ message: INTERNAL_ERROR_MESSAGE, extensions: { code: "INTERNAL_SERVER_ERROR" } }]
    });
    expect(logged).toEqual(["Request failed at -: RangeError: Maximum call stack size exceeded"]);
  });

  it.each([
    ["inline fragments", "{ " + "...{".repeat(20000) + " a " + "}".repeat(20000) + " }"],
    ["a list value", "{ a(x: " + "[".repeat(20000) + "]".repeat(20000) + ") }"]
  ])("answers a document of deeply nested %s as a plain syntax error", async (_, query) => {
    expect(await answer(JSON.stringify({ query }))).toEqual({
      status: 400,
      errors: [{ message: UNPARSABLE_MESSAGE, extensions: { code: "GRAPHQL_PARSE_FAILED" } }]
    });
    expect(logged).toEqual([]);
  });

  it("keeps the answers to mistakes in the request", async () => {
    const query = "query one { a } query two { a }";
    const messages = async (body: unknown) => {
      const { status, errors } = await answer(JSON.stringify(body));
      return [status, ...errors.map((e: { message: string }) => e.message)];
    };

    expect(await messages({ query, operationName: "three" })).toEqual([
      400,
      'Unknown operation named "three".'
    ]);
    expect(await messages({ query })).toEqual([
      400,
      "Must provide operation name if query contains multiple operations."
    ]);
    expect(await messages([{ query: "{ a }" }])).toEqual([400, "Operation batching disabled."]);
    expect(await messages({ query: "subscription { a }" })).toEqual([
      400,
      "Schema is not configured for subscriptions."
    ]);
    expect(await messages({ query: "{ a " })).toEqual([
      400,
      "Syntax Error: Expected Name, found <EOF>."
    ]);
    expect(await messages({ query: "{ b }" })).toEqual([
      400,
      'Cannot query field "b" on type "Query". Did you mean "a"?'
    ]);

    const variables = { x: [1] };
    expect(await messages({ query: "query($x: [String!]) { a(x: $x) }", variables })).toEqual([
      400,
      'Variable "$x" got invalid value 1 at "x[0]"; String cannot represent a non string value: 1'
    ]);
    expect(logged).toEqual([]);
  });
});
