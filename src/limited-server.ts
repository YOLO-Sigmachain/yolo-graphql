import { ApolloServer } from "apollo-server";
import type { ErrorRequestHandler } from "express";
import { Server } from "http";

export const MAX_BODY_SIZE = "1mb";

type MiddlewareOptions = Parameters<ApolloServer["getMiddleware"]>[0];

// Errors raised before GraphQL sees the request (body too large, malformed JSON): the
// status and a short text, never the stack trace Express shows outside production.
const requestErrorHandler: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) {
    return next(error);
  }

  const status = Number.isInteger(error?.status) && error.status >= 400 ? error.status : 500;
  const message = status < 500 && error?.expose ? String(error.message) : "Request failed";
  res.status(status).type("text/plain").send(message);
};

/**
 * apollo-server's standalone server with a 1 MB request body limit (it accepts 50 MB) and a
 * `listen` that rejects when the port cannot be opened instead of throwing an unhandled
 * "error" event.
 */
export class LimitedApolloServer extends ApolloServer {
  override getMiddleware(options: MiddlewareOptions = {}) {
    const router = super.getMiddleware({ ...options, bodyParserConfig: { limit: MAX_BODY_SIZE } });
    router.use(requestErrorHandler);
    return router;
  }

  override async listen(...opts: Parameters<ApolloServer["listen"]>) {
    const httpServer = (this as unknown as { httpServer: Server }).httpServer;
    let onError: (e: Error) => void = () => undefined;
    const failed = new Promise<never>((_, reject) => {
      onError = reject;
      httpServer.once("error", onError);
    });

    try {
      return await Promise.race([super.listen(...opts), failed]);
    } finally {
      httpServer.off("error", onError);
    }
  }
}
