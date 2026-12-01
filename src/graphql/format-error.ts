import { InvalidAddress } from "@fleet-sdk/core";
import { ApolloError } from "apollo-server";
import { GraphQLError, GraphQLFormattedError } from "graphql";
import { ArgumentValidationError } from "type-graphql";
import { errorText } from "../utils";

export const INTERNAL_ERROR_MESSAGE = "Internal server error";
export const BUSY_MESSAGE = "The server is busy, try again later";

// pg-pool's message when no database connection frees up within connectionTimeoutMillis
const POOL_TIMEOUT_MESSAGE = "timeout exceeded when trying to connect";
const NON_NULL_MESSAGE = /^Cannot return null for non-nullable field [\w.]+\.$/;

/**
 * Whether an error comes from inside the server rather than from the request: anything a
 * resolver did not raise on purpose as a GraphQL error. Validation, syntax and input errors
 * (an invalid address among them), Apollo's own errors and errors raised by resolvers (the
 * node's reason for refusing a transaction among them) are not internal.
 */
export function isInternalError(error: GraphQLError): boolean {
  const original = error.originalError;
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
 */
export function formatError(error: GraphQLError): GraphQLFormattedError {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { exception, ...extensions } = error.extensions ?? {};
  let message = error.message;

  if (isInternalError(error)) {
    const original = error.originalError as Error;
    const path = error.path ? error.path.join(".") : "-";
    console.error(`Request failed at ${path}: ${original.name}: ${errorText(original)}`);

    message = original.message === POOL_TIMEOUT_MESSAGE ? BUSY_MESSAGE : INTERNAL_ERROR_MESSAGE;
    extensions.code = "INTERNAL_SERVER_ERROR";
  }

  return {
    message,
    ...(error.locations && { locations: error.locations }),
    ...(error.path && { path: error.path }),
    extensions
  };
}
