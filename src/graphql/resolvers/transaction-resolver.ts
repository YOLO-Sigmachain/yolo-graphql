import { GraphQLResolveInfo } from "graphql";
import { Args, ArgsType, Ctx, Field, Info, Int, Query, Resolver } from "type-graphql";
import { Transaction } from "../objects/transaction";
import { MAX_ADDRESS_LENGTH, removeUndefined } from "../../utils";
import { GraphQLContext } from "../context-type";
import { PaginationArguments } from "./pagination-arguments";
import { ArrayMaxSize, MaxLength } from "class-validator";

@ArgsType()
class TransactionArguments {
  /** @deprecated */
  @Field(() => String, { nullable: true })
  transactionId?: string;

  @Field(() => [String], { nullable: true })
  @ArrayMaxSize(20)
  transactionIds?: string[];

  @Field(() => String, { nullable: true })
  headerId?: string;

  @Field(() => Int, { nullable: true })
  inclusionHeight?: number;

  /** @deprecated */
  @Field(() => String, { nullable: true })
  @MaxLength(MAX_ADDRESS_LENGTH)
  address?: string;

  @Field(() => [String], { nullable: true })
  @ArrayMaxSize(20)
  @MaxLength(MAX_ADDRESS_LENGTH, { each: true })
  addresses?: string[];

  @Field(() => Int, { nullable: true })
  minHeight?: number;

  @Field(() => Int, { nullable: true })
  maxHeight?: number;
}

@Resolver(Transaction)
export class TransactionResolver {
  @Query(() => [Transaction])
  async transactions(
    @Args({ validate: true })
    {
      transactionId,
      transactionIds,
      headerId,
      inclusionHeight,
      address,
      addresses,
      minHeight,
      maxHeight
    }: TransactionArguments,
    @Args({ validate: true }) { skip, take }: PaginationArguments,
    @Ctx() context: GraphQLContext,
    @Info() info: GraphQLResolveInfo
  ) {
    return await context.repository.transactions.find({
      resolverInfo: info,
      where: removeUndefined({
        transactionId,
        headerId,
        inclusionHeight
      }),
      transactionIds,
      address,
      addresses,
      minHeight,
      maxHeight,
      skip,
      take
    });
  }
}
