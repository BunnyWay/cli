/**
 * The question a use case asks once it knows what it would do and before it
 * changes anything ("Import 1,204 videos into talks?"). An action that asks
 * says `confirms` in the IR, so the CLI gives it `--force`, asks at a
 * terminal, and refuses to run with nobody to answer and no `--force`. The
 * default is yes, for MCP, whose client asks the person. A no isn't a failure: the use case
 * answers with a result saying nothing was done.
 */
import { Context, Effect } from "effect";

export interface ApprovalService {
  readonly ask: (question: string) => Effect.Effect<boolean>;
}

export const Approval = Context.Reference<ApprovalService>("@bunny.net/domain/Approval", {
  defaultValue: () => ({ ask: () => Effect.succeed(true) }),
});
