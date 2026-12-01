import { DatabaseContext } from "../context/database-context";

export type GraphQLContext = {
  repository: DatabaseContext;
  cacheGeneration: number;
};

export type GraphQLContextWithArgs<T> = GraphQLContext & {
  args: T;
};
