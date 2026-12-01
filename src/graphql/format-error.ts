import { InvalidAddress } from "@fleet-sdk/core";
import { ApolloError } from "apollo-server";
import { GraphQLError, GraphQLFormattedError } from "graphql";
import { ArgumentValidationError } from "type-graphql";
import { MAX_MESSAGE_LENGTH } from "../consts";
import { errorText } from "../utils";

export const INTERNAL_ERROR_MESSAGE = "Internal server error";
export const BUSY_MESSAGE = "The server is busy, try again later";
export const UNPARSABLE_MESSAGE = "Syntax Error: the document could not be parsed.";

// pg-pool's message when no database connection frees up within connectionTimeoutMillis
const POOL_TIMEOUT_MESSAGE = "timeout exceeded when trying to connect";
const NON_NULL_MESSAGE = /^Cannot return null for non-nullable field [\w.]+\.$/;

// Messages meant for the client that reach formatError with no original error
const PLAIN_MESSAGES = [
  "Operation batching disabled.",
  "Schema is not configured for subscriptions.",
  "Must provide operation name if query contains multiple operations.",
  "Must provide an operation.",
  "Too many errors processing variables, error limit reached. Execution aborted."
];
const PLAIN_MESSAGE_PREFIXES = [
  "Cannot return null for non-nullable field",
  "Unknown operation named"
];

/**
 * Whether an error comes from inside the server rather than from the request: anything a
 * resolver did not raise on purpose as a GraphQL error. Validation, syntax and input errors
 * (an invalid address among them), Apollo's own errors and errors raised by resolvers (the
 * node's reason for refusing a transaction among them) are not internal.
 *
 * An error thrown outside the resolvers (a stack overflow on deeply nested variables, for
 * one) arrives with no original error and the code INTERNAL_SERVER_ERROR. So do a few
 * messages meant for the client, such as an unknown operation name; anything else that
 * arrives that way is internal.
 */
export function isInternalError(error: GraphQLError): boolean {
  const original = error.originalError;
  if (original === undefined) {
    return (
      error.extensions?.code === "INTERNAL_SERVER_ERROR" &&
      !PLAIN_MESSAGES.includes(error.message) &&
      !PLAIN_MESSAGE_PREFIXES.some((prefix) => error.message.startsWith(prefix))
    );
  }

  if (!(original instanceof Error)) {
    return false;
  }

  return !(
    original instanceof GraphQLError ||
    original instanceof ApolloError ||
    original instanceof ArgumentValidationError ||
    original instanceof InvalidAddress ||
    NON_NULL_MESSAGE.test(original.message)
  );
}

/**
 * Removes `extensions.exception` (SQL text, stack traces, validation targets) from every error
 * and replaces the message of internal errors with a generic one, logging them in one line.
 * A document the parser gave up on without a syntax error of its own (nested too deeply for
 * it, for one) is answered as a plain syntax error. No message is answered beyond its first
 * MAX_MESSAGE_LENGTH characters: some repeat the client's input, at any length.
 */
export function formatError(error: GraphQLError): GraphQLFormattedError {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { exception, ...extensions } = error.extensions ?? {};
  let message = error.message;

  if (isInternalError(error)) {
    const original = error.originalError ?? error;
    const path = error.path ? error.path.join(".") : "-";
    console.error(`Request failed at ${path}: ${original.name}: ${errorText(original)}`);

    message = original.message === POOL_TIMEOUT_MESSAGE ? BUSY_MESSAGE : INTERNAL_ERROR_MESSAGE;
    extensions.code = "INTERNAL_SERVER_ERROR";
  } else if (extensions.code === "GRAPHQL_PARSE_FAILED" && !message.startsWith("Syntax Error")) {
    message = UNPARSABLE_MESSAGE;
  }

  if (message.length > MAX_MESSAGE_LENGTH) {
    message = message.slice(0, MAX_MESSAGE_LENGTH);
  }

  return {
    message,
    ...(error.locations && { locations: error.locations }),
    ...(error.path && { path: error.path }),
    extensions
  };
}
