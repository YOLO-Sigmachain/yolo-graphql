import "reflect-metadata";
import { graphql, GraphQLSchema } from "graphql";
import { generateSchema } from "../src/graphql/schema";
import { nodeService } from "../src/services";

// the database and the node as they are before the first block
const emptyChain = {
  repository: {
    headers: { getLastHeaderId: async () => undefined, getMaxHeight: async () => null },
    boxes: { getMaxGlobalIndex: async () => null },
    transactions: { getMaxGlobalIndex: async () => null },
    epochs: { getLast: async () => null }
  }
};

async function settle() {
  for (let i = 0; i < 10; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

// Jest fails the running test on an unhandled rejection, which is how the crash at height
// zero shows here (the field that failed second was left unhandled).
describe("state at height zero", () => {
  let schema: GraphQLSchema;

  beforeAll(async () => {
    jest.spyOn(console, "log").mockImplementation(() => undefined);
    schema = await generateSchema();
  });

  afterAll(() => jest.restoreAllMocks());

  beforeEach(() => {
    jest
      .spyOn(nodeService, "getNodeInfo")
      .mockResolvedValue({ data: { network: "testnet", difficulty: null } } as never);
  });

  it("answers { state { blockId difficulty } } with errors and leaves nothing unhandled", async () => {
    const result = await graphql({
      schema,
      source: "{ state { blockId difficulty } }",
      contextValue: emptyChain
    });
    await settle();

    // graphql-js reports the first of the two failures
    expect(result.data).toBeNull();
    expect(result.errors).toHaveLength(1);
    expect(result.errors?.[0].message).toMatch(
      /^Cannot return null for non-nullable field State\.(blockId|difficulty)\.$/
    );
  });

  it("still answers the network", async () => {
    const result = await graphql({ schema, source: "{ state { network } }", contextValue: emptyChain });
    expect(result).toEqual({ data: { state: { network: "testnet" } } });
  });
});
