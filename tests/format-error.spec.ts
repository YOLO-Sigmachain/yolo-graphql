import { ErgoAddress } from "@fleet-sdk/core";
import { ApolloError, formatApolloErrors, UserInputError } from "apollo-server-core";
import { ValidationError } from "class-validator";
import { GraphQLError } from "graphql";
import { ArgumentValidationError } from "type-graphql";
import {
  BUSY_MESSAGE,
  formatError,
  INTERNAL_ERROR_MESSAGE,
  isInternalError
} from "../src/graphql/format-error";

// errors as Apollo hands them to formatError: located by graphql-js, then enriched
function asApolloWould(original: Error | undefined, message = original?.message ?? "x") {
  const located = new GraphQLError(message, undefined, undefined, undefined, ["state", "blockId"], original);
  return formatApolloErrors([located], { debug: true, formatter: formatError })[0];
}

class QueryFailedError extends Error {
  query = "SELECT secret FROM somewhere";
  parameters = ["value"];
  constructor() {
    super('relation "somewhere" does not exist');
    this.name = "QueryFailedError";
  }
}

describe("formatError", () => {
  let logged: string[];
  beforeEach(() => {
    logged = [];
    jest.spyOn(console, "error").mockImplementation((line) => logged.push(String(line)));
  });
  afterEach(() => jest.restoreAllMocks());

  it("hides internal errors and logs them in one line", () => {
    const formatted = asApolloWould(
      new TypeError("Cannot destructure property 'headerId' of '(intermediate value)'")
    );

    expect(formatted).toEqual({
      message: INTERNAL_ERROR_MESSAGE,
      path: ["state", "blockId"],
      extensions: { code: "INTERNAL_SERVER_ERROR" }
    });
    expect(logged).toEqual([
      "Request failed at state.blockId: TypeError: Cannot destructure property 'headerId' of '(intermediate value)'"
    ]);
  });

  it("removes SQL text and stack traces", () => {
    const formatted = asApolloWould(new QueryFailedError());
    const text = JSON.stringify(formatted);

    expect(formatted.message).toBe(INTERNAL_ERROR_MESSAGE);
    expect(text).not.toMatch(/SELECT|somewhere|stacktrace|exception|\.ts:|\.js:/);
  });

  it("answers a database pool timeout as busy", () => {
    const formatted = asApolloWould(new Error("timeout exceeded when trying to connect"));
    expect(formatted.message).toBe(BUSY_MESSAGE);
  });

  it("keeps the message of errors raised by resolvers, such as the node's reason", () => {
    const reason = "Malformed transaction: Every input of the transaction should be in UTXO.";
    const formatted = asApolloWould(new GraphQLError(reason));

    expect(formatted).toEqual({
      message: reason,
      path: ["state", "blockId"],
      extensions: { code: "INTERNAL_SERVER_ERROR" }
    });
    expect(logged).toEqual([]);
  });

  it("keeps validation and Apollo messages but drops the validation details", () => {
    const detail = Object.assign(new ValidationError(), {
      property: "addresses",
      target: { addresses: ["a"] },
      value: ["a"],
      constraints: { arrayMaxSize: "addresses must contain no more than 20 elements" },
      children: []
    });
    const validation = new ArgumentValidationError([detail]);
    const formatted = asApolloWould(validation);

    expect(formatted.message).toBe("Argument Validation Error");
    expect(formatted.extensions).toEqual({ code: "INTERNAL_SERVER_ERROR" });

    // as Apollo raises it when a client sends a stored-query hash
    const persisted = new ApolloError("PersistedQueryNotSupported", "PERSISTED_QUERY_NOT_SUPPORTED");
    const [notSupported] = formatApolloErrors([persisted], {
      formatter: formatError
    });
    expect(notSupported).toEqual({
      message: "PersistedQueryNotSupported",
      extensions: { code: "PERSISTED_QUERY_NOT_SUPPORTED" }
    });

    const [input] = formatApolloErrors([new UserInputError("bad input")], { formatter: formatError });
    expect(input).toEqual({ message: "bad input", extensions: { code: "BAD_USER_INPUT" } });
  });

  it("keeps the message for an invalid address", () => {
    let invalid: Error | undefined;
    try {
      ErgoAddress.fromBase58("notAnAddress");
    } catch (e) {
      invalid = e as Error;
    }

    expect(asApolloWould(invalid).message).toBe("Invalid Ergo address: notAnAddress");
    expect(logged).toEqual([]);
  });

  it("keeps graphql-js errors that have no original error", () => {
    const [depth] = formatApolloErrors(
      [new GraphQLError("'' exceeds maximum operation depth of 5")],
      { debug: true, formatter: formatError }
    );
    expect(depth).toEqual({
      message: "'' exceeds maximum operation depth of 5",
      extensions: { code: "INTERNAL_SERVER_ERROR" }
    });
  });

  it("keeps graphql-js's non-null messages", () => {
    const original = new Error("Cannot return null for non-nullable field State.params.");
    expect(isInternalError(new GraphQLError("x", undefined, undefined, undefined, [], original))).toBe(
      false
    );
  });
});
