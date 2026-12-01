import { HttpQueryError } from "apollo-server-core";
import {
  buildSchema,
  getIntrospectionQuery,
  Kind,
  OperationDefinitionNode,
  parse,
  specifiedRules,
  validate
} from "graphql";
import {
  checkQueryLimits,
  countDocumentFields,
  countDocumentNodes,
  countLineBreaks,
  FieldCounter,
  introspectionTooDeep,
  queryLimits,
  SameNamePairs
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

// introspection lists nested `levels` deep: possibleTypes { interfaces { possibleTypes { ...
function nestedLists(levels: number) {
  let selection = "name";
  for (let i = levels - 1; i >= 0; i--) {
    selection = `${i % 2 === 0 ? "possibleTypes" : "interfaces"} { name ${selection} }`;
  }

  return `{ __type(name: "IBox") { ${selection} } }`;
}

// a field with a list argument of `values` integers: 8 syntax nodes plus one for each value
function listOf(values: number) {
  return `{ a(x: [${"1,".repeat(values)}]) }`;
}

function refusalOf(run: () => unknown) {
  let thrown: unknown;
  try {
    run();
  } catch (e) {
    thrown = e;
  }

  expect(thrown).toBeInstanceOf(HttpQueryError);
  const error = thrown as HttpQueryError;
  return { status: error.statusCode, body: JSON.parse(error.message) };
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

  it("counts the fields that carry an alias, with fragments expanded", () => {
    const aliased = (query: string) => {
      const document = parse(query);
      const operation = document.definitions.find(
        (d) => d.kind === Kind.OPERATION_DEFINITION
      ) as OperationDefinitionNode;
      return new FieldCounter(document, CAP).aliased(operation.selectionSet);
    };

    expect(aliased("{ a b { c d } }")).toBe(0);
    expect(aliased("{ x: a b { y: c z: c d } ... on Q { w: e } }")).toBe(4);
    // an alias equal to the field name changes nothing in the answer
    expect(aliased("{ a: a b: b }")).toBe(0);
    // two aliases in F, spread three times, and one in the operation
    expect(aliased("{ p { ...F } q { ...F ...F } r: s } fragment F on X { x: a y: b c }")).toBe(7);
    expect(aliased("{ " + "a { ".repeat(70) + "x: b" + " }".repeat(70) + " }")).toBe(CAP);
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

describe("countDocumentNodes", () => {
  it("counts every syntax node, not only fields", () => {
    // document, operation, selection set, field, name
    expect(countDocumentNodes(parse("{ a }"), CAP)).toBe(5);
    expect(countDocumentNodes(parse(listOf(10)), CAP)).toBe(18);
    // each directive: directive, name, argument, name, value
    expect(countDocumentNodes(parse("{ a @skip(if: false) @skip(if: false) }"), CAP)).toBe(15);
  });

  it("stops one past the cap instead of walking a large document", () => {
    const document = parse(listOf(200000));
    expect(countDocumentNodes(document, CAP * 10)).toBe(200008);
    expect(countDocumentNodes(document, 1000)).toBe(1001);
  });
});

describe("countLineBreaks", () => {
  it("counts a line feed, a carriage return, and the two together as one", () => {
    expect(countLineBreaks("{ a }", CAP)).toBe(0);
    expect(countLineBreaks("{\n a\n}\n", CAP)).toBe(3);
    expect(countLineBreaks("{\r\n a\r\n}", CAP)).toBe(2);
    expect(countLineBreaks("{\r a\r}", CAP)).toBe(2);
    expect(countLineBreaks("\n\r\r\n\n\r", CAP)).toBe(5);
  });

  it("stops one past the cap", () => {
    expect(countLineBreaks("\n".repeat(100000), 250)).toBe(251);
    expect(countLineBreaks("\r\n".repeat(250), 250)).toBe(250);
  });
});

describe("SameNamePairs", () => {
  const pairs = (query: string) => {
    const document = parse(query);
    const operation = document.definitions.find(
      (d) => d.kind === Kind.OPERATION_DEFINITION
    ) as OperationDefinitionNode;
    return new SameNamePairs(document).count(operation.selectionSet);
  };

  it("counts pairs of fields under one response name, wherever they are", () => {
    expect(pairs("{ a b c { d } }")).toBe(0);
    // x four times: 6 pairs; a twice: 1 pair
    expect(pairs("{ a { x x } a { x y } ... on Q { x } }")).toBe(7);
  });

  it("goes by the alias when there is one", () => {
    expect(pairs("{ x: a x: b c }")).toBe(1);
    expect(pairs("{ a x: a y: a }")).toBe(0);
  });

  it("counts a fragment once for every spread", () => {
    // x: 2 in each of 3 spreads = 6 fields, 15 pairs; a: 3 fields, 3 pairs
    expect(pairs("{ a { ...F } a { ...F } a { ...F } } fragment F on X { x x }")).toBe(18);
    // x: 2 x 2 x 2 = 8 fields, 28 pairs
    expect(
      pairs(`{ ...A ...A }
        fragment A on Q { ...B ...B }
        fragment B on Q { x x }`)
    ).toBe(28);
  });

  it("counts a deep fan-out of spreads quickly", () => {
    const levels = 60;
    const parts = ["{ ...F0 }"];
    for (let i = 0; i < levels; i++) {
      parts.push(`fragment F${i} on Q { ...F${i + 1} ...F${i + 1} }`);
    }
    parts.push(`fragment F${levels} on Q { x }`);

    const started = Date.now();
    expect(pairs(parts.join("\n"))).toBeGreaterThan(1e30);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("ends on a fragment cycle or an unknown fragment; deep nesting is past any limit", () => {
    const cycle = "{ x ...A } fragment A on Q { x ...B } fragment B on Q { ...A ...Missing }";
    expect(pairs(cycle)).toBe(1);
    const depth = 70;
    expect(pairs("{ " + "a { ".repeat(depth) + "b" + " }".repeat(depth) + " }")).toBe(Infinity);
  });

  it("measures the standard introspection query at under half the default limit", () => {
    expect(pairs(getIntrospectionQuery())).toBe(3723);
    expect(
      pairs(
        getIntrospectionQuery({
          descriptions: true,
          specifiedByUrl: true,
          directiveIsRepeatable: true,
          schemaDescription: true,
          inputValueDeprecation: true
        })
      )
    ).toBe(3748);
    expect(pairs(WALLET_CONF_TX_QUERY)).toBe(19);
  });
});

describe("introspectionTooDeep", () => {
  const tooDeep = (query: string) => introspectionTooDeep(parse(query));

  it("refuses lists nested three deep and allows two", () => {
    expect(tooDeep(nestedLists(2))).toBe(false);
    expect(tooDeep(nestedLists(3))).toBe(true);
    expect(tooDeep(nestedLists(40))).toBe(true);
  });

  it("counts fields, interfaces, possibleTypes and inputFields, with other fields between", () => {
    expect(
      tooDeep(`{ __schema { types {
        fields { type { inputFields { type { interfaces { name } } } } }
      } } }`)
    ).toBe(true);
    expect(
      tooDeep(`{ __schema { types {
        fields { type { ofType { ofType { inputFields { name } } } } }
      } } }`)
    ).toBe(false);
  });

  it("does not count lists side by side", () => {
    expect(
      tooDeep(`{ __type(name: "X") {
        fields { name } interfaces { name } possibleTypes { name } inputFields { name }
        ofType { fields { name } interfaces { name } }
      } }`)
    ).toBe(false);
  });

  it("is not misled by aliases", () => {
    expect(
      tooDeep(`{ t: __type(name: "X") {
        a: fields { type { b: interfaces { c: possibleTypes { name } } } }
      } }`)
    ).toBe(true);
  });

  it("follows fragment spreads and inline fragments", () => {
    expect(
      tooDeep(`
        { __type(name: "X") { ...A } }
        fragment A on __Type { fields { type { ...B } } }
        fragment B on __Type { ... on __Type { interfaces { ...C } } }
        fragment C on __Type { possibleTypes { name } }`)
    ).toBe(true);
    expect(
      tooDeep(`
        { __type(name: "X") { ...A ...C } }
        fragment A on __Type { fields { type { ...C } } }
        fragment C on __Type { possibleTypes { name } }`)
    ).toBe(false);
  });

  it("finds introspection inside fragments, used or not", () => {
    const lists = "fragment T on __Type { fields { type { fields { type { fields { name } } } } } }";
    const used = `{ ...S } fragment S on Query { __schema { types { ...T } } } ${lists}`;
    const unused = `{ a } fragment Unused on Query { x: __type(name: "X") { ...T } } ${lists}`;
    expect(tooDeep(used)).toBe(true);
    expect(tooDeep(unused)).toBe(true);
  });

  it("ignores the same field names outside introspection", () => {
    expect(
      tooDeep("{ a { fields { interfaces { possibleTypes { inputFields { name } } } } } }")
    ).toBe(false);
  });

  it("allows the standard introspection query with every option", () => {
    expect(tooDeep(getIntrospectionQuery())).toBe(false);
    expect(
      tooDeep(
        getIntrospectionQuery({
          descriptions: true,
          specifiedByUrl: true,
          directiveIsRepeatable: true,
          schemaDescription: true,
          inputValueDeprecation: true
        })
      )
    ).toBe(false);
  });

  it("measures a fragment once however often it is spread", () => {
    // 60 levels of two spreads each: 2^60 paths when every path is walked
    const levels = 60;
    const parts = ["{ __schema { types { ...F0 } } }"];
    for (let i = 0; i < levels; i++) {
      parts.push(`fragment F${i} on __Type { ...F${i + 1} ...F${i + 1} }`);
    }

    const shallow = [...parts, `fragment F${levels} on __Type { fields { name } }`];
    const deep = [
      ...parts,
      `fragment F${levels} on __Type { fields { type { ...L } } }`,
      "fragment L on __Type { fields { type { fields { name } } } }"
    ];

    const started = Date.now();
    expect(tooDeep(shallow.join("\n"))).toBe(false);
    expect(tooDeep(deep.join("\n"))).toBe(true);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("counts nesting deeper than 64 levels as too deep", () => {
    const nested = (levels: number) =>
      `{ __type(name: "X") { ${"ofType { ".repeat(levels)}name${" }".repeat(levels)} } }`;
    expect(tooDeep(nested(60))).toBe(false);
    expect(tooDeep(nested(70))).toBe(true);
  });

  it("ends on a fragment cycle", () => {
    expect(
      tooDeep(`{ __type(name: "X") { ...A } }
        fragment A on __Type { fields { type { ...B } } }
        fragment B on __Type { ofType { ...A } }`)
    ).toBe(false);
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
    const fields = (n: number) => Array.from({ length: n }, (_, i) => `b${i}`).join(" ");
    expect(checkQueryLimits(parse(`{ a { ${fields(299)} } }`), 8, 300)).toBeUndefined();
    expect(checkQueryLimits(parse(`{ a { ${fields(300)} } }`), 8, 300)).toBe(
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

  it("allows exactly the node limit and refuses one more", () => {
    expect(countDocumentNodes(parse(listOf(992)), CAP)).toBe(1000);
    expect(checkQueryLimits(parse(listOf(992)), 8, 300)).toBeUndefined();
    expect(checkQueryLimits(parse(listOf(993)), 8, 300)).toBe(
      "The document has more than 1000 syntax nodes."
    );

    expect(checkQueryLimits(parse(listOf(12)), 8, 300, 20)).toBeUndefined();
    expect(checkQueryLimits(parse(listOf(13)), 8, 300, 20)).toBe(
      "The document has more than 20 syntax nodes."
    );
  });

  it("refuses documents of few fields and many other nodes", () => {
    const refused = "The document has more than 1000 syntax nodes.";
    const floods = [
      `{ __typename ${"@skip(if:false)".repeat(66000)} }`,
      `{ boxes(boxIds:[${"1,".repeat(125000)}]){boxId} }`,
      `{ info(${Array.from({ length: 50000 }, (_, i) => `a${i}:1`).join(" ")}){version} }`,
      `query(${Array.from({ length: 50000 }, (_, i) => `$v${i}:Int`).join(" ")}){ __typename }`,
      "query a{...F} ".repeat(18000) + "fragment F on Query{__typename}"
    ];

    for (const flood of floods) {
      const document = parse(flood);
      expect(countDocumentFields(document, 301)).toBeLessThan(10);
      expect(checkQueryLimits(document, 8, 300)).toBe(refused);
    }
  });

  it("allows exactly the limit of same-name pairs and refuses one more", () => {
    // x five times: 10 pairs
    const document = parse("{ a { x x x } b { x x } }");
    expect(checkQueryLimits(document, 8, 300, 1000, 10)).toBeUndefined();
    expect(checkQueryLimits(document, 8, 300, 1000, 9)).toBe(
      "The operation has more than 9 pairs of fields with the same response name."
    );

    // 126 fields under one name: 7875 pairs; 128: 8128
    const same = (n: number) => parse(`{ a { ${"x ".repeat(n)} } }`);
    expect(checkQueryLimits(same(126), 8, 300)).toBeUndefined();
    expect(checkQueryLimits(same(128), 8, 300)).toBe(
      "The operation has more than 8000 pairs of fields with the same response name."
    );
  });

  it("counts same-name pairs with fragments expanded, for every operation", () => {
    // each spread of F brings 40 fields named x: 3 spreads are 120 fields, 7140 pairs; 4 are 12720
    const fragment = `fragment F on X { ${"x ".repeat(40)} }`;
    const spreads = (n: number) => Array.from({ length: n }, () => "p { ...F }").join(" ");
    expect(checkQueryLimits(parse(`{ ${spreads(3)} } ${fragment}`), 8, 300)).toBeUndefined();
    expect(checkQueryLimits(parse(`{ ${spreads(4)} } ${fragment}`), 8, 300)).toBe(
      "The operation has more than 8000 pairs of fields with the same response name."
    );
    expect(
      checkQueryLimits(parse(`query q { a } query r { ${spreads(4)} } ${fragment}`), 8, 300)
    ).toBe("The operation has more than 8000 pairs of fields with the same response name.");
  });

  it("refuses two same-named parents whose 148 subfields each conflict pair by pair", () => {
    const parent = (field: string) => `a: p { ${`x: ${field} `.repeat(148)} }`;
    expect(checkQueryLimits(parse(`{ o { ${parent("f")} ${parent("g")} } }`), 8, 300)).toBe(
      "The operation has more than 8000 pairs of fields with the same response name."
    );
  });

  it("allows exactly the limit of aliases and refuses one more", () => {
    const aliased = (n: number) =>
      parse(`{ a { ${Array.from({ length: n }, (_, i) => `x${i}: b`).join(" ")} } }`);
    expect(checkQueryLimits(aliased(30), 8, 300)).toBeUndefined();
    expect(checkQueryLimits(aliased(31), 8, 300)).toBe("The operation uses more than 30 aliases.");

    expect(checkQueryLimits(aliased(5), 8, 300, 1000, 8000, 5)).toBeUndefined();
    expect(checkQueryLimits(aliased(6), 8, 300, 1000, 8000, 5)).toBe(
      "The operation uses more than 5 aliases."
    );
    // a limit above the field limit still counts past it
    expect(checkQueryLimits(aliased(290), 8, 300, 1000, 8000, 400)).toBeUndefined();
  });

  it("counts aliases with fragments expanded, for every operation", () => {
    // each spread of F brings 8 aliases
    const fragment = "fragment F on X { a: f b: f c: f d: f e: f g: f h: f i: f }";
    const spreads = (n: number) => Array.from({ length: n }, (_, i) => `p${i} { ...F }`).join(" ");
    expect(checkQueryLimits(parse(`{ o { ${spreads(3)} } } ${fragment}`), 8, 300)).toBeUndefined();
    expect(checkQueryLimits(parse(`{ o { ${spreads(4)} } } ${fragment}`), 8, 300)).toBe(
      "The operation uses more than 30 aliases."
    );
    expect(
      checkQueryLimits(parse(`query q { o } query r { o { ${spreads(4)} } } ${fragment}`), 8, 300)
    ).toBe("The operation uses more than 30 aliases.");
  });

  it("allows the standard introspection query and the wallet's largest query: no aliases", () => {
    expect(checkQueryLimits(parse(getIntrospectionQuery()), 8, 300, 1000, 8000, 1)).toBeUndefined();
    expect(checkQueryLimits(parse(WALLET_CONF_TX_QUERY), 8, 300, 1000, 8000, 1)).toBeUndefined();
  });

  it("refuses a fragment that no operation uses, however little it holds", () => {
    expect(checkQueryLimits(parse("{ a } fragment F on Query { b }"), 8, 300)).toBe(
      'Fragment "F" is never used.'
    );
    // used only by another unused fragment
    const fragments = "fragment F on Query { ...G } fragment G on Query { b }";
    expect(checkQueryLimits(parse(`{ a } ${fragments}`), 8, 300)).toBe(
      'Fragment "F" is never used.'
    );
    expect(checkQueryLimits(parse(`{ ...F } ${fragments}`), 8, 300)).toBeUndefined();
  });

  it("refuses fragment cycles, whether an operation reaches them or not", () => {
    const cycle = "fragment A on Query { ...B } fragment B on Query { ...A }";
    expect(checkQueryLimits(parse(`{ a } fragment U on Query { a ...A } ${cycle}`), 8, 300)).toBe(
      'Fragment "U" is never used.'
    );
    expect(checkQueryLimits(parse(`{ a } ${cycle}`), 8, 300)).toBe('Fragment "A" is never used.');
    expect(checkQueryLimits(parse(`{ a ...A } ${cycle}`), 8, 300)).toBe(
      'Cannot spread fragment "A" within itself.'
    );
    expect(checkQueryLimits(parse(`{ a { ...A } } ${cycle}`), 8, 300)).toBe(
      'Cannot spread fragment "A" within itself.'
    );
  });

  it("refuses a lattice of unused fragments without walking its paths", () => {
    // 40 levels of two fragments, each spreading both of the next level: 2^40 paths
    const levels = 40;
    const parts = ["{ a }"];
    for (let i = 0; i < levels; i++) {
      for (const name of ["A", "B"]) {
        parts.push(`fragment ${name}${i} on Query { ...A${i + 1} ...B${i + 1} }`);
      }
    }
    parts.push(`fragment A${levels} on Query { a } fragment B${levels} on Query { a }`);

    const started = Date.now();
    expect(checkQueryLimits(parse(parts.join("\n")), 8, 300)).toMatch(
      /^Fragment "[AB]0" is never used\.$/
    );
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("refuses deeply nested introspection lists, allows the standard introspection query", () => {
    expect(checkQueryLimits(parse(nestedLists(40)), 8, 300)).toBe(
      "Maximum introspection depth exceeded"
    );
    expect(checkQueryLimits(parse(nestedLists(2)), 8, 300)).toBeUndefined();
    expect(checkQueryLimits(parse(getIntrospectionQuery()), 8, 300)).toBeUndefined();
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

  it("stops validation with a 400 answer on a flood of nodes, before the other rules run", () => {
    // 20000 errors for the other rules, each of which reads the whole document again
    const document = parse(`{ a ${"@skip(if:false)".repeat(20000)} }`);
    const started = Date.now();
    const refusal = refusalOf(() =>
      validate(schema, document, [...specifiedRules, queryLimits(2, 5)])
    );

    expect(Date.now() - started).toBeLessThan(500);
    expect(refusal).toEqual({
      status: 400,
      body: {
        errors: [
          {
            message: "The document has more than 1000 syntax nodes.",
            extensions: { code: "GRAPHQL_VALIDATION_FAILED" }
          }
        ]
      }
    });

    const rules = [...specifiedRules, queryLimits(2, 5, 20)];
    expect(refusalOf(() => validate(schema, parse(listOf(13)), rules)).body.errors[0].message).toBe(
      "The document has more than 20 syntax nodes."
    );
  });

  it("passes errors up to the limit through and stops validation at one more", () => {
    const unknownFields = (n: number) =>
      parse(`{ ${Array.from({ length: n }, (_, i) => `u${i}`).join(" ")} }`);
    const rules = [...specifiedRules, queryLimits(100, 300)];

    const atLimit = validate(schema, unknownFields(50), rules);
    expect(atLimit).toHaveLength(50);
    expect(atLimit).toEqual(validate(schema, unknownFields(50), specifiedRules));

    expect(refusalOf(() => validate(schema, unknownFields(51), rules))).toEqual({
      status: 400,
      body: {
        errors: [
          {
            message: "Too many validation errors.",
            extensions: { code: "GRAPHQL_VALIDATION_FAILED" }
          }
        ]
      }
    });

    const two = [...specifiedRules, queryLimits(100, 300, 1000, 2)];
    expect(validate(schema, unknownFields(2), two)).toHaveLength(2);
    expect(refusalOf(() => validate(schema, unknownFields(3), two)).status).toBe(400);
  });

  it("stops at the limit wherever the rule is listed, the errors of later rules included", () => {
    const first = [queryLimits(100, 300, 1000, 2), ...specifiedRules];
    expect(validate(schema, parse("{ u0 u1 }"), first)).toHaveLength(2);
    expect(refusalOf(() => validate(schema, parse("{ u0 u1 u2 }"), first)).status).toBe(400);
  });

  it("leaves the answer for a document with a few errors exactly as it was", () => {
    const document = parse("query($v: Int) { c b(y: 1) a { d } }");
    const limited = validate(schema, document, [...specifiedRules, queryLimits(8, 300)]);
    const plain = validate(schema, document, specifiedRules);

    expect(plain.map((e) => e.message)).toEqual([
      'Cannot query field "c" on type "Query". Did you mean "a" or "b"?',
      'Unknown argument "y" on field "Query.b". Did you mean "x"?',
      'Field "a" must not have a selection since type "Int" has no subfields.',
      'Variable "$v" is never used.'
    ]);
    expect(limited).toEqual(plain);
    expect(JSON.stringify(limited)).toBe(JSON.stringify(plain));
  });

  it("refuses 299 fields that conflict pair by pair without building an error for each", () => {
    const wide = buildSchema(
      "type Query { o: O } type O { f0: Int f1: Int f2: Int f3: Int f4: Int f5: Int f6: Int }"
    );
    const fields = Array.from({ length: 299 }, (_, i) => `a: f${i % 7}`).join(" ");
    const document = parse("\n".repeat(10000) + `{ o { ${fields} } }`);

    // with the limits on same-name pairs and aliases out of the way, to reach the other rules
    const rules = [...specifiedRules, queryLimits(8, 300, 1000, 50, 1e9, 1e9)];
    const started = Date.now();
    const refusal = refusalOf(() => validate(wide, document, rules));
    expect(Date.now() - started).toBeLessThan(1000);
    expect(refusal.body.errors[0].message).toBe("Too many validation errors.");

    expect(
      refusalOf(() => validate(wide, document, [...specifiedRules, queryLimits(8, 300)])).body
        .errors[0].message
    ).toBe("The operation has more than 8000 pairs of fields with the same response name.");
  });

  it("stops validation with a 400 answer on too many aliases or an unused fragment", () => {
    const rules = [...specifiedRules, queryLimits(40, 300)];
    const aliased = Array.from({ length: 31 }, (_, i) => `x${i}: a`).join(" ");
    expect(refusalOf(() => validate(schema, parse(`{ ${aliased} }`), rules))).toEqual({
      status: 400,
      body: {
        errors: [
          {
            message: "The operation uses more than 30 aliases.",
            extensions: { code: "GRAPHQL_VALIDATION_FAILED" }
          }
        ]
      }
    });
    expect(
      refusalOf(() => validate(schema, parse("{ a } fragment F on Query { a }"), rules)).body
        .errors[0].message
    ).toBe('Fragment "F" is never used.');
  });

  it("stops validation with a 400 answer on deeply nested introspection lists", () => {
    const rules = [...specifiedRules, queryLimits(2, 300)];
    expect(refusalOf(() => validate(schema, parse(nestedLists(40)), rules))).toEqual({
      status: 400,
      body: {
        errors: [
          {
            message: "Maximum introspection depth exceeded",
            extensions: { code: "GRAPHQL_VALIDATION_FAILED" }
          }
        ]
      }
    });
    expect(validate(schema, parse(getIntrospectionQuery()), rules)).toEqual([]);
  });
});
