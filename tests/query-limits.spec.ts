import { HttpQueryError } from "apollo-server-core";
import { buildSchema, Kind, OperationDefinitionNode, parse, specifiedRules, validate } from "graphql";
import {
  checkQueryLimits,
  countDocumentFields,
  FieldCounter,
  queryLimits
} from "../src/graphql/query-limits";

const CAP = 100000;

function counts(query: string, cap = CAP) {
  const document = parse(query);
  const counter = new FieldCounter(document, cap);
  const operation = document.definitions.find(
    (d) => d.kind === Kind.OPERATION_DEFINITION
  ) as OperationDefinitionNode;

  return {
    root: counter.root(operation.selectionSet),
    total: counter.total(operation.selectionSet),
    problem: counter.problem
  };
}

function aliases(n: number, selection = "{ balance { nanoErgs } }") {
  return Array.from({ length: n }, (_, i) => `a${i}: addresses(addresses: ["x"]) ${selection}`).join(
    " "
  );
}

// fleet-sdk's confirmed transactions query, the largest document the web wallet sends
const WALLET_CONF_TX_QUERY =
  "query confirmedTransactions($addresses: [String!], $transactionIds: [String!], $skip: Int, $take: Int  $onlyRelevantOutputs: Boolean) { transactions(addresses: $addresses, transactionIds: $transactionIds, skip: $skip, take: $take) { transactionId timestamp inputs { proofBytes extension index box { boxId transactionId index value creationHeight ergoTree assets { tokenId amount } additionalRegisters } } dataInputs { boxId } outputs(relevantOnly: $onlyRelevantOutputs) { boxId transactionId index value creationHeight ergoTree assets { tokenId amount } additionalRegisters } inclusionHeight headerId index } }";

describe("FieldCounter", () => {
  it("counts aliases of the same field separately", () => {
    expect(counts(`{ ${aliases(30)} }`)).toEqual({ root: 30, total: 90, problem: undefined });
  });

  it("counts top-level fields through fragments and inline fragments", () => {
    const query = `
      query { ...Two ... on Query { c d } e }
      fragment Two on Query { a b }`;
    expect(counts(query)).toMatchObject({ root: 5, total: 5 });
  });

  it("counts nested fields and __typename", () => {
    expect(counts("{ a { b { c __typename } d } }")).toMatchObject({ root: 1, total: 5 });
  });

  it("counts a fragment once for every spread", () => {
    const spreads = Array.from({ length: 100 }, () => "...F").join(" ");
    const query = `{ a { ${spreads} } } fragment F on X { b c }`;
    // `a` plus 100 x (b, c); duplicates are not merged
    expect(counts(query)).toMatchObject({ root: 1, total: 201 });
  });

  it("expands nested fragment spreads", () => {
    const query = `
      { ...A }
      fragment A on Query { ...B ...B x }
      fragment B on Query { ...C ...C ...C }
      fragment C on Query { y z }`;
    // A = 2 x B + 1, B = 3 x C, C = 2
    expect(counts(query)).toMatchObject({ root: 13, total: 13 });
  });

  it("counts a deep fragment-spread bomb quickly and stops at the cap", () => {
    // 20 levels of 10 spreads each: 10^20 fields when expanded
    const levels = 20;
    const parts = ["{ ...F0 }"];
    for (let i = 0; i < levels; i++) {
      parts.push(`fragment F${i} on Query { ${Array(10).fill(`...F${i + 1}`).join(" ")} }`);
    }
    parts.push(`fragment F${levels} on Query { __typename }`);

    const started = Date.now();
    const result = counts(parts.join("\n"), 301);
    expect(Date.now() - started).toBeLessThan(500);
    expect(result).toMatchObject({ root: 301, total: 301 });
  });

  it("stops at the cap for a long fragment chain without deep recursion", () => {
    const parts = ["{ ...F0 }"];
    for (let i = 0; i < 20000; i++) {
      parts.push(`fragment F${i} on Query { a ...F${i + 1} }`);
    }
    parts.push("fragment F20000 on Query { a }");
    expect(counts(parts.join("\n"), 301)).toMatchObject({ root: 301, total: 301 });
    expect(checkQueryLimits(parse(parts.join("\n")), 8, 300)).toBeDefined();
  });

  it("counts deep nesting as the cap", () => {
    const depth = 100;
    const query = "{ " + "a { ".repeat(depth) + "b" + " }".repeat(depth) + " }";
    expect(counts(query, 301).total).toBe(301);
  });

  it("reports fragment cycles and unknown fragments without looping", () => {
    expect(counts("{ ...A } fragment A on Query { a ...B } fragment B on Query { ...A }").problem).toBe(
      'Cannot spread fragment "A" within itself.'
    );
    expect(counts("{ a ...Missing }").problem).toBe('Unknown fragment "Missing".');
  });
});

describe("countDocumentFields", () => {
  it("counts every written field, unused fragments included, and stops at the cap", () => {
    expect(countDocumentFields(parse("{ a { b } } fragment F on Q { c d }"), CAP)).toBe(4);
    expect(countDocumentFields(parse(`{ ${"a ".repeat(1000)} }`), 301)).toBe(301);
  });
});

describe("checkQueryLimits", () => {
  it("allows exactly the top-level limit and refuses one more", () => {
    expect(checkQueryLimits(parse(`{ ${aliases(8)} }`), 8, 300)).toBeUndefined();
    expect(checkQueryLimits(parse(`{ ${aliases(9)} }`), 8, 300)).toBe(
      "The operation selects more than 8 top-level fields."
    );
  });

  it("allows exactly the total limit and refuses one more", () => {
    // 1 + 299 = 300 fields, then 301
    expect(checkQueryLimits(parse(`{ a { ${"b ".repeat(299)} } }`), 8, 300)).toBeUndefined();
    expect(checkQueryLimits(parse(`{ a { ${"b ".repeat(300)} } }`), 8, 300)).toBe(
      "The document selects more than 300 fields."
    );
  });

  it("refuses an operation whose fragments expand past the total limit", () => {
    const spreads = Array.from({ length: 151 }, () => "...F").join(" ");
    expect(checkQueryLimits(parse(`{ ${spreads} } fragment F on Query { a b }`), 8, 300)).toBe(
      "The operation selects more than 8 top-level fields."
    );
    expect(
      checkQueryLimits(parse(`{ x { ${spreads} } } fragment F on X { a b }`), 8, 300)
    ).toBe("The operation selects more than 300 fields.");
  });

  it("refuses a large unused fragment", () => {
    expect(
      checkQueryLimits(parse(`{ a } fragment F on Query { ${"b ".repeat(400)} }`), 8, 300)
    ).toBe("The document selects more than 300 fields.");
  });

  it("allows the web wallet's largest query", () => {
    expect(checkQueryLimits(parse(WALLET_CONF_TX_QUERY), 8, 300)).toBeUndefined();
  });
});

describe("queryLimits", () => {
  const schema = buildSchema("type Query { a: Int, b(x: Int): Int }");

  it("passes a document within the limits to the other rules", () => {
    const rules = [...specifiedRules, queryLimits(2, 5)];
    expect(validate(schema, parse("{ a b(x: 1) }"), rules)).toEqual([]);
    expect(validate(schema, parse("{ c }"), rules)[0].message).toMatch(/Cannot query field "c"/);
  });

  it("stops validation with a 400 answer when a limit is broken", () => {
    let thrown: unknown;
    try {
      validate(schema, parse("{ a b x: a }"), [...specifiedRules, queryLimits(2, 5)]);
    } catch (e) {
      thrown = e;
    }

    expect(thrown).toBeInstanceOf(HttpQueryError);
    const error = thrown as HttpQueryError;
    expect(error.statusCode).toBe(400);
    expect(JSON.parse(error.message)).toEqual({
      errors: [
        {
          message: "The operation selects more than 2 top-level fields.",
          extensions: { code: "GRAPHQL_VALIDATION_FAILED" }
        }
      ]
    });
  });
});
