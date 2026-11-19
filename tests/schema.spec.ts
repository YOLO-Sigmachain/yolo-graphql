import "reflect-metadata";
import { GraphQLObjectType, isNonNullType } from "graphql";
import { generateSchema } from "../src/graphql/schema";

describe("schema", () => {
  it("should declare Box.transaction as nullable (genesis boxes have no transaction)", async () => {
    const schema = await generateSchema();
    const box = schema.getType("Box") as GraphQLObjectType;

    expect(isNonNullType(box.getFields().transaction.type)).toBe(false);
  });
});
