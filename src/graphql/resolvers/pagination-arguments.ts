import { IsDefined, Max, Min } from "class-validator";
import { ArgsType, Field, Int } from "type-graphql";
import { MIN_SKIP, MAX_TAKE, MIN_TAKE, DEFAULT_TAKE, DEFAULT_MAX_SKIP } from "../../consts";
import { positiveIntSetting } from "../../utils";

const MAX_SKIP = positiveIntSetting("MAX_SKIP", DEFAULT_MAX_SKIP);

@ArgsType()
export abstract class PaginationArguments {
  @Field(() => Int, { defaultValue: MIN_SKIP })
  @Min(MIN_SKIP)
  @Max(MAX_SKIP)
  @IsDefined()
  skip = MIN_SKIP;

  @Field(() => Int, { defaultValue: DEFAULT_TAKE })
  @Min(MIN_TAKE)
  @Max(MAX_TAKE)
  @IsDefined()
  take = DEFAULT_TAKE;
}
