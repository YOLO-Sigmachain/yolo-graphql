import { gql } from "apollo-server";
import { request } from "http";
import { AddressInfo } from "net";
import { LimitedApolloServer } from "../src/limited-server";

function post(port: number, body: string): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, method: "POST", path: "/", headers: { "content-type": "application/json" } },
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

describe("LimitedApolloServer", () => {
  const typeDefs = gql`
    type Query {
      a: Int
    }
  `;
  const resolvers = { Query: { a: () => 1 } };
  let server: LimitedApolloServer;
  let port: number;

  beforeAll(async () => {
    server = new LimitedApolloServer({ typeDefs, resolvers });
    const info = await server.listen({ port: 0, host: "127.0.0.1" });
    port = (info as unknown as AddressInfo).port;
  });

  afterAll(() => server.stop());

  it("answers a normal request", async () => {
    expect(await post(port, JSON.stringify({ query: "{ a }" }))).toEqual({
      status: 200,
      text: '{"data":{"a":1}}\n'
    });
  });

  it("refuses a body over 1 MB with a short answer", async () => {
    const body = JSON.stringify({ query: "{ a }", variables: { pad: "x".repeat(1024 * 1024) } });
    const { status, text } = await post(port, body);
    expect(status).toBe(413);
    expect(text).toBe("request entity too large");
  });

  it("answers malformed JSON without a stack trace", async () => {
    const { status, text } = await post(port, "{ not json");
    expect(status).toBe(400);
    expect(text).not.toMatch(/\n\s+at |node_modules|\.js:/);
  });

  it("rejects when the port is taken", async () => {
    const second = new LimitedApolloServer({ typeDefs, resolvers });
    await expect(second.listen({ port, host: "127.0.0.1" })).rejects.toMatchObject({
      code: "EADDRINUSE"
    });
  });
});
