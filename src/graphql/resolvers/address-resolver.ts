import { GraphQLResolveInfo } from "graphql";
import { GraphQLContextWithArgs } from "../context-type";
import { Address } from "../objects/address";
import { isFieldSelected } from "./utils";
import {
  Args,
  ArgsType,
  Ctx,
  Field,
  FieldResolver,
  Info,
  Query,
  Resolver,
  Root
} from "type-graphql";
import { ArrayMaxSize, MaxLength } from "class-validator";
import { MAX_ADDRESS_LENGTH } from "../../utils";

@ArgsType()
class AddressesQueryArgs {
  @Field(() => [String], { nullable: false })
  @ArrayMaxSize(20)
  @MaxLength(MAX_ADDRESS_LENGTH, { each: true })
  addresses!: string[];
}

type ContextArgs = {
  height?: number;
};

@Resolver(Address)
export class AddressResolver {
  @Query(() => [Address])
  async addresses(
    @Args({ validate: true }) { addresses }: AddressesQueryArgs,
    @Ctx() context: GraphQLContextWithArgs<ContextArgs>,
    @Info() info: GraphQLResolveInfo
  ) {
    const balances = isFieldSelected(info, "balance")
      ? await context.repository.boxes.sum({
          where: { addresses },
          include: {
            nanoErgs: isFieldSelected(info, "balance.nanoErgs"),
            assets: isFieldSelected(info, "balance.assets")
          }
        })
      : [];

    const usedSelected = isFieldSelected(info, "used");
    const boxesCountSelected = isFieldSelected(info, "boxesCount");
    const boxesCount =
      usedSelected || boxesCountSelected
        ? await context.repository.boxes.getAddressesBoxCount({
            where: { addresses }
          })
        : [];

    return addresses.map((address) => {
      return {
        address,
        balance: balances.find((b) => b.address === address) || { nanoErgs: 0, assets: [] },
        used: boxesCount.find((b) => b.address === address) ? true : false,
        boxesCount: boxesCount.find((b) => b.address === address)?.boxesCount || 0
      };
    });
  }

  @FieldResolver()
  async transactionsCount(
    @Root() root: Address,
    @Ctx() context: GraphQLContextWithArgs<ContextArgs>
  ) {
    return await context.repository.transactions.count({
      where: {
        address: root.address
      }
    });
  }
}
