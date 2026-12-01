import { ErgoAddress } from "@fleet-sdk/core";
import {
  ApolloError,
  formatApolloErrors,
  SyntaxError as ApolloSyntaxError,
  UserInputError,
  ValidationError as ApolloValidationError
} from "apollo-server-core";
import { ValidationError } from "class-validator";
import { GraphQLError } from "graphql";
import { ArgumentValidationError } from "type-graphql";
import {
  BUSY_MESSAGE,
  formatError,
  INTERNAL_ERROR_MESSAGE,
  isInternalError,
  UNPARSABLE_MESSAGE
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

  it("hides errors that have no original error and logs them in one line", () => {
    // as Apollo hands over an error thrown outside the resolvers
    const thrown = new RangeError("Maximum call stack size exceeded");
    const [overflow] = formatApolloErrors([thrown], { debug: true, formatter: formatError });
    expect(overflow).toEqual({
      message: INTERNAL_ERROR_MESSAGE,
      extensions: { code: "INTERNAL_SERVER_ERROR" }
    });

    const bare = new GraphQLError("something inside went wrong");
    const [other] = formatApolloErrors([bare], { formatter: formatError });
    expect(other).toEqual({
      message: INTERNAL_ERROR_MESSAGE,
      extensions: { code: "INTERNAL_SERVER_ERROR" }
    });

    expect(logged).toEqual([
      "Request failed at -: RangeError: Maximum call stack size exceeded",
      "Request failed at -: GraphQLError: something inside went wrong"
    ]);
  });

  it.each([
    new Error("Operation batching disabled."),
    new GraphQLError("Schema is not configured for subscriptions."),
    new GraphQLError("Must provide operation name if query contains multiple operations."),
    new GraphQLError("Must provide an operation."),
    new GraphQLError(
      "Too many errors processing variables, error limit reached. Execution aborted."
    ),
    new GraphQLError('Unknown operation named "b".'),
    new GraphQLError("Cannot return null for non-nullable field State.params.")
  ])("keeps a message meant for the client that has no original error: %s", (error) => {
    const [formatted] = formatApolloErrors([error], { debug: true, formatter: formatError });
    expect(formatted).toEqual({
      message: error.message,
      extensions: { code: "INTERNAL_SERVER_ERROR" }
    });
    expect(logged).toEqual([]);
  });

  it("keeps validation errors, which carry their own code", () => {
    const depth = new ApolloValidationError("'' exceeds maximum operation depth of 5");
    const [formatted] = formatApolloErrors([depth], { debug: true, formatter: formatError });
    expect(formatted).toEqual({
      message: "'' exceeds maximum operation depth of 5",
      extensions: { code: "GRAPHQL_VALIDATION_FAILED" }
    });
    expect(logged).toEqual([]);
  });

  it("answers a document the parser gave up on as a plain syntax error", () => {
    // as Apollo hands over a stack overflow inside the parser
    const overflow = new ApolloSyntaxError("Maximum call stack size exceeded");
    const [formatted] = formatApolloErrors([overflow], { debug: true, formatter: formatError });
    expect(formatted).toEqual({
      message: UNPARSABLE_MESSAGE,
      extensions: { code: "GRAPHQL_PARSE_FAILED" }
    });

    const syntax = new ApolloSyntaxError("Syntax Error: Expected Name, found <EOF>.");
    const [kept] = formatApolloErrors([syntax], { debug: true, formatter: formatError });
    expect(kept).toEqual({
      message: "Syntax Error: Expected Name, found <EOF>.",
      extensions: { code: "GRAPHQL_PARSE_FAILED" }
    });
    expect(logged).toEqual([]);
  });

  it("answers at most the first 1000 characters of any message", () => {
    const reason = "x".repeat(5000);
    expect(asApolloWould(new GraphQLError(reason)).message).toBe("x".repeat(1000));

    const [input] = formatApolloErrors([new UserInputError(reason)], { formatter: formatError });
    expect(input.message).toBe("x".repeat(1000));

    const exact = "y".repeat(1000);
    expect(asApolloWould(new GraphQLError(exact)).message).toBe(exact);
  });

  it("keeps graphql-js's non-null messages", () => {
    const original = new Error("Cannot return null for non-nullable field State.params.");
    expect(isInternalError(new GraphQLError("x", undefined, undefined, undefined, [], original))).toBe(
      false
    );
  });
});
