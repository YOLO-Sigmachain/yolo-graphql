import { Resolver, FieldResolver, Ctx, Query, Info, Root } from "type-graphql";
import { GraphQLError, GraphQLResolveInfo } from "graphql";
import { State } from "../objects";
import { GraphQLContext } from "../context-type";
import { describeNodeError, nodeDetail, nodeService } from "../../services";
import { AxiosError } from "axios";
import { isFieldSelected } from "./utils";

@Resolver(State)
export class StateResolver {
  @Query(() => State)
  async state(@Info() info: GraphQLResolveInfo) {
    const networkSelected = isFieldSelected(info, "network");
    const difficultySelected = isFieldSelected(info, "difficulty");
    const stateObject: {
      network?: string;
      difficulty?: number;
    } = {};
    if (networkSelected || difficultySelected) {
      try {
        const response = await nodeService.getNodeInfo();
        if (networkSelected) {
          stateObject["network"] = response.data.network;
        }
        if (difficultySelected) {
          stateObject["difficulty"] = response.data.difficulty;
        }
      } catch (e) {
        if (e instanceof AxiosError) {
          if (e.response?.data?.error === 400) {
            throw new GraphQLError(
              nodeDetail(e.response.data.detail, "The node refused the request")
            );
          }
        }

        console.error(describeNodeError(e));
        throw new GraphQLError("Unknown error");
      }
    }
    return stateObject;
  }

  // The node's fields are resolved asynchronously like the others: a field that fails
  // synchronously (the node reports no difficulty before the first block) would stop
  // graphql-js from handling its siblings' failures and leave them unhandled.
  @FieldResolver()
  async network(@Root() state: State) {
    return state.network;
  }

  @FieldResolver()
  async difficulty(@Root() state: State) {
    return state.difficulty;
  }

  @FieldResolver()
  async blockId(@Ctx() context: GraphQLContext) {
    return await context.repository.headers.getLastHeaderId();
  }

  @FieldResolver()
  async height(@Ctx() context: GraphQLContext) {
    return await context.repository.headers.getMaxHeight();
  }

  @FieldResolver()
  async boxGlobalIndex(@Ctx() context: GraphQLContext) {
    return await context.repository.boxes.getMaxGlobalIndex();
  }

  @FieldResolver()
  async transactionGlobalIndex(@Ctx() context: GraphQLContext) {
    return await context.repository.transactions.getMaxGlobalIndex();
  }

  @FieldResolver()
  async params(@Ctx() context: GraphQLContext, @Info() info: GraphQLResolveInfo) {
    return await context.repository.epochs.getLast(info);
  }
}
