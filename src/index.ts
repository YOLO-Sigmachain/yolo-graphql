import "dotenv/config";
import "reflect-metadata";

import {
  ApolloServerPluginCacheControl,
  ApolloServerPluginLandingPageGraphQLPlayground
} from "apollo-server-core";
import responseCachePlugin from "apollo-server-plugin-response-cache";
import { GraphQLSchema } from "graphql";
import depthLimit from "graphql-depth-limit";
import { blockWatcher } from "./block-watcher";
import { cacheGeneration, flushCache, OptionalRedisCache, redisClient } from "./caching";
import {
  DEFAULT_MAX_ALIASES,
  DEFAULT_MAX_FIELDS,
  DEFAULT_MAX_NODES,
  DEFAULT_MAX_QUERY_DEPTH,
  DEFAULT_MAX_QUERY_LENGTH,
  DEFAULT_MAX_QUERY_LINES,
  DEFAULT_MAX_QUERY_VARIABLES_LENGTH,
  DEFAULT_MAX_ROOT_FIELDS,
  DEFAULT_MAX_SAME_NAME_PAIRS,
  DEFAULT_MAX_VALIDATION_ERRORS,
  MAX_CACHE_AGE
} from "./consts";
import { DatabaseContext } from "./context/database-context";
import { initializeDataSource } from "./data-source";
import { formatError } from "./graphql/format-error";
import { queryLengthLimit, queryLimits } from "./graphql/query-limits";
import { generateSchema } from "./graphql/schema";
import { LimitedApolloServer } from "./limited-server";
import { nodeService } from "./services";
import { errorText, positiveIntSetting } from "./utils";

const { TS_NODE_DEV, MAX_QUERY_DEPTH, PORT, HOST } = process.env;

(async () => {
  const [dataSource, schema] = await Promise.all([initializeDataSource(), generateSchema()]);
  const dataContext = new DatabaseContext(dataSource);

  nodeService.checkUrl();
  startBlockWatcher(dataContext);
  await startServer(schema, dataContext);
})().catch((e) => {
  console.error(`Start-up failed: ${errorText(e)}`);
  process.exit(1);
});

async function startServer(schema: GraphQLSchema, dataContext: DatabaseContext) {
  const server = new LimitedApolloServer({
    csrfPrevention: true,
    persistedQueries: false,
    cache: "bounded",
    allowBatchedHttpRequests: false,
    schema,
    introspection: true,
    // the cache generation at the start of the request: an answer is not written to the cache
    // when the cache was emptied (a new block) while the request ran
    context: () => ({ repository: dataContext, cacheGeneration: cacheGeneration() }),
    formatError,
    plugins: [
      queryLengthLimit(
        positiveIntSetting("MAX_QUERY_LENGTH", DEFAULT_MAX_QUERY_LENGTH),
        positiveIntSetting("MAX_QUERY_LINES", DEFAULT_MAX_QUERY_LINES),
        positiveIntSetting("MAX_QUERY_VARIABLES_LENGTH", DEFAULT_MAX_QUERY_VARIABLES_LENGTH)
      ),
      ApolloServerPluginCacheControl({
        defaultMaxAge: MAX_CACHE_AGE,
        calculateHttpHeaders: true
      }),
      responseCachePlugin({
        cache: new OptionalRedisCache({ client: redisClient }),
        shouldWriteToCache: (requestContext) =>
          requestContext.context.cacheGeneration === cacheGeneration()
      }),
      ApolloServerPluginLandingPageGraphQLPlayground()
    ],
    validationRules: [
      queryLimits(
        positiveIntSetting("MAX_ROOT_FIELDS", DEFAULT_MAX_ROOT_FIELDS),
        positiveIntSetting("MAX_FIELDS", DEFAULT_MAX_FIELDS),
        positiveIntSetting("MAX_NODES", DEFAULT_MAX_NODES),
        positiveIntSetting("MAX_VALIDATION_ERRORS", DEFAULT_MAX_VALIDATION_ERRORS),
        positiveIntSetting("MAX_SAME_NAME_PAIRS", DEFAULT_MAX_SAME_NAME_PAIRS),
        positiveIntSetting("MAX_ALIASES", DEFAULT_MAX_ALIASES)
      ),
      depthLimit(
        MAX_QUERY_DEPTH ? parseInt(MAX_QUERY_DEPTH, 10) : DEFAULT_MAX_QUERY_DEPTH,
        undefined,
        (depths) => {
          if (TS_NODE_DEV === "true") {
            console.log("Query depths:", depths);
          }
        }
      )
    ]
  });
  const { url } = await server.listen({ port: PORT ? parseInt(PORT, 10) : 3000, host: HOST });
  console.log(`🚀 Server ready at ${url}`);
}

async function startBlockWatcher(dataContext: DatabaseContext) {
  blockWatcher.start(dataContext.headers).onNewBlock(() => flushCache());

  console.log("🚀 Block watcher started");
}
