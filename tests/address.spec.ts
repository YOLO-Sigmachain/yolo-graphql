import "reflect-metadata";
import { ErgoAddress } from "@fleet-sdk/core";
import { ApolloServer, UserInputError } from "apollo-server";
import { ApolloServerPluginCacheControl } from "apollo-server-core";
import { ADDRESS_CACHE_SIZE } from "../src/consts";
import { RepositoryDataContext } from "../src/context/base-repository";
import { UnconfirmedBoxRepository } from "../src/context/unconfirmed-box-repository";
import { generateSchema } from "../src/graphql/schema";
import { addressToErgoTree, MAX_ADDRESS_LENGTH } from "../src/utils";

const ADDRESS = "9fRAWhdxEsTcdb8PhGNrZfwqa65zfkuYHAMmkQLcic1gdLSV5vA";

describe("addressToErgoTree", () => {
  afterEach(() => jest.restoreAllMocks());

  it("gives the ergo tree of an address", () => {
    const ergoTree = ErgoAddress.fromBase58(ADDRESS).ergoTree;
    expect(ergoTree).toMatch(/^0008cd[0-9a-f]{66}$/);
    expect(addressToErgoTree(ADDRESS)).toBe(ergoTree);
  });

  it("refuses an address over the length limit without decoding it", () => {
    const decode = jest.spyOn(ErgoAddress, "fromBase58");
    const tooLong = "2".repeat(MAX_ADDRESS_LENGTH + 1);

    expect(MAX_ADDRESS_LENGTH).toBe(2048);
    expect(() => addressToErgoTree(tooLong)).toThrow(UserInputError);
    expect(() => addressToErgoTree(tooLong)).toThrow(
      "An address is longer than 2048 characters."
    );
    expect(decode).not.toHaveBeenCalled();
  });

  it("decodes a repeated address once, a failing one included", () => {
    const decode = jest.spyOn(ErgoAddress, "fromBase58");
    const valid = ErgoAddress.fromBase58(ADDRESS).encode();
    const invalid = "2".repeat(MAX_ADDRESS_LENGTH);
    decode.mockClear();

    for (let i = 0; i < 31; i++) {
      addressToErgoTree(valid + "");
      expect(() => addressToErgoTree(invalid)).toThrow(/^Invalid Ergo address/);
    }

    expect(decode.mock.calls.filter(([address]) => address === invalid)).toHaveLength(1);
    expect(decode.mock.calls.filter(([address]) => address === valid).length).toBeLessThanOrEqual(1);
  });

  it("keeps only the most recently used addresses", () => {
    const decode = jest.spyOn(ErgoAddress, "fromBase58");
    const calls = (address: string) => decode.mock.calls.filter(([a]) => a === address).length;
    const attempt = (address: string) => {
      try {
        addressToErgoTree(address);
      } catch {
        // an invalid address is remembered like a valid one
      }
    };

    attempt("first");
    attempt("second");
    for (let i = 0; i < ADDRESS_CACHE_SIZE - 2; i++) {
      attempt(`filler${i}`);
    }

    // the cache is full; using "first" again keeps it, the next new address pushes "second" out
    attempt("first");
    attempt("one more");
    attempt("first");
    attempt("second");
    expect(calls("first")).toBe(1);
    expect(calls("second")).toBe(2);
  });
});

describe("address arguments", () => {
  let server: ApolloServer;
  // any use of the database fails the test
  const repository = new Proxy(
    {},
    {
      get: (_, name) => {
        throw new Error(`repository.${String(name)} was used`);
      }
    }
  );
  const tooLong = "2".repeat(MAX_ADDRESS_LENGTH + 1);

  beforeAll(async () => {
    jest.spyOn(console, "log").mockImplementation(() => undefined);
    server = new ApolloServer({
      schema: await generateSchema(),
      context: { repository },
      plugins: [ApolloServerPluginCacheControl()]
    });
    jest.restoreAllMocks();
  });

  it.each([
    ["boxes(address)", `{ boxes(address: "${tooLong}") { boxId } }`],
    ["boxes(addresses)", `{ boxes(addresses: ["${ADDRESS}", "${tooLong}"]) { boxId } }`],
    ["transactions(address)", `{ transactions(address: "${tooLong}") { transactionId } }`],
    ["transactions(addresses)", `{ transactions(addresses: ["${tooLong}"]) { transactionId } }`],
    ["addresses(addresses)", `{ addresses(addresses: ["${tooLong}"]) { address } }`],
    ["mempool.boxes(addresses)", `{ mempool { boxes(addresses: ["${tooLong}"]) { boxId } } }`],
    [
      "mempool.transactions(address)",
      `{ mempool { transactions(address: "${tooLong}") { transactionId } } }`
    ],
    [
      "mempool.transactions(addresses)",
      `{ mempool { transactions(addresses: ["${tooLong}"]) { transactionId } } }`
    ],
    ["mempool.addresses(addresses)", `{ mempool { addresses(addresses: ["${tooLong}"]) { address } } }`]
  ])("refuses an over-long address in %s before the resolver runs", async (_, query) => {
    const decode = jest.spyOn(ErgoAddress, "fromBase58");
    const result = await server.executeOperation({ query });

    expect(result.errors?.map((e) => e.message)).toEqual(["Argument Validation Error"]);
    expect(decode).not.toHaveBeenCalled();
    decode.mockRestore();
  });

  it("refuses an over-long address in mempool.boxes(address) where it is decoded", async () => {
    jest.spyOn(console, "log").mockImplementation(() => undefined);
    // the one address argument whose length the argument checks cannot see
    const decode = jest.spyOn(ErgoAddress, "fromBase58");
    const query = `{ mempool { boxes(address: "${tooLong}") { boxId } } }`;
    // the real repository on a data source that fails the test when it is queried
    const dataSource = { getRepository: () => repository } as unknown as RepositoryDataContext;
    const unconfirmedBoxes = new UnconfirmedBoxRepository({
      dataSource,
      graphQLDataLoader: repository
    } as unknown as RepositoryDataContext);
    const mempool = new ApolloServer({
      schema: await generateSchema(),
      context: { repository: { unconfirmedBoxes } },
      plugins: [ApolloServerPluginCacheControl()]
    });
    const result = await mempool.executeOperation({ query });

    expect(result.errors?.map((e) => [e.message, e.extensions?.code])).toEqual([
      ["An address is longer than 2048 characters.", "BAD_USER_INPUT"]
    ]);
    expect(decode).not.toHaveBeenCalled();
    jest.restoreAllMocks();
  });
});
