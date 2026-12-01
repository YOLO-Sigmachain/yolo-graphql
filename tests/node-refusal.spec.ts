import "reflect-metadata";
import { AxiosError, AxiosHeaders } from "axios";
import { graphql, GraphQLSchema } from "graphql";
import { generateSchema } from "../src/graphql/schema";
import { nodeService } from "../src/services";

// a 400 answer of the node carrying `data`
function refusal(data: unknown) {
  const config = { method: "post", url: "http://node.example/transactions", headers: new AxiosHeaders() };
  const response = { status: 400, statusText: "", data, headers: {}, config };
  return new AxiosError("Request failed", "ERR_BAD_REQUEST", config, {}, response);
}

const TRANSACTION = { id: "x", inputs: [], dataInputs: [], outputs: [] };

describe("a refusal by the node", () => {
  let schema: GraphQLSchema;

  beforeAll(async () => {
    jest.spyOn(console, "log").mockImplementation(() => undefined);
    schema = await generateSchema();
  });

  afterEach(() => jest.restoreAllMocks());

  const messageOf = async (source: string) => {
    const result = await graphql({
      schema,
      source,
      variableValues: { t: TRANSACTION },
      contextValue: {}
    });
    return result.errors?.map((e) => e.message);
  };
  const check = "mutation($t: SignedTransaction!) { checkTransaction(signedTransaction: $t) }";
  const submit = "mutation($t: SignedTransaction!) { submitTransaction(signedTransaction: $t) }";

  it.each([
    ["checkTransaction", check, "checkTransaction" as const],
    ["submitTransaction", submit, "submitTransaction" as const]
  ])("gives the node's reason for %s, or a plain sentence when there is none", async (_, source, call) => {
    const node = jest.spyOn(nodeService, call);

    node.mockRejectedValueOnce(refusal({ error: 400, detail: "Malformed transaction: no inputs." }));
    expect(await messageOf(source)).toEqual(["Malformed transaction: no inputs."]);

    node.mockRejectedValueOnce(refusal({ error: 400 }));
    expect(await messageOf(source)).toEqual(["The node refused the transaction"]);

    node.mockRejectedValueOnce(refusal({ error: 400, detail: { a: [1, 2, { b: "c" }] } }));
    expect(await messageOf(source)).toEqual(["The node refused the transaction"]);

    node.mockRejectedValueOnce(refusal({ error: 400, detail: "d".repeat(30000) }));
    expect(await messageOf(source)).toEqual(["d".repeat(1000)]);
  });

  it("gives a plain sentence for the node's state as well", async () => {
    jest.spyOn(nodeService, "getNodeInfo").mockRejectedValue(refusal({ error: 400 }));
    expect(await messageOf("{ state { network } }")).toEqual(["The node refused the request"]);
  });
});
