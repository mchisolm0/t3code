import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import { readAloudText, splitReadAloudSpans } from "@t3tools/shared/read-aloud";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type * as Atom from "effect/reactivity/Atom";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { createEnvironmentCommand } from "./runtime.ts";
import { derivePendingThreadRequests } from "./threadRequests.ts";
import * as ThreadSnapshotLoader from "./threadSnapshotHttp.ts";
import { resolveActiveThreadRun } from "./threadWorkflows.ts";

/** About 40 seconds of speech. */
const MAX_SPOKEN_REPLY = 600;

export type SpokenThreadReply = { readonly title: string; readonly working: boolean } & (
  | { readonly kind: "none" }
  | {
      readonly kind: "question" | "approval" | "message";
      /** Empty when nothing in it can be read out, such as a message that is only code. */
      readonly text: string;
      readonly shortened: boolean;
      /** The active run has said nothing yet, so this is not about what the agent does now. */
      readonly fromEarlierRun: boolean;
    }
);

/** What an assistant such as Siri says for a thread: what it waits on, else its last message. */
function spokenThreadReply(
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "messages" | "runs" | "runtimeRequests" | "thread" | "turnItems"
  >,
  maxLength: number,
): SpokenThreadReply {
  const { title } = projection.thread;
  const working = resolveActiveThreadRun(projection) !== null;
  const speak = (
    kind: "question" | "approval" | "message",
    markdown: string,
    fromEarlierRun = false,
  ) => {
    const spans = splitReadAloudSpans(readAloudText(markdown, true), maxLength);
    const text = spans[0]?.text ?? "";
    return { kind, title, text, shortened: spans.length > 1, working, fromEarlierRun };
  };
  const { approvals, userInputs } = derivePendingThreadRequests(projection);
  const [approval] = approvals;
  // Not `detail`: it can be the raw command, which may hold a secret.
  if (approval !== undefined) return speak("approval", approval.reason ?? "");
  const [userInput] = userInputs;
  if (userInput !== undefined) {
    return speak("question", userInput.questions.map(({ question }) => question).join("\n\n"));
  }
  const last = projection.messages.findLast(
    ({ role, text }) => role === "assistant" && text.trim() !== "",
  );
  if (last === undefined) return { kind: "none", title, working };
  // Not the newest active run: that can be a queued one, behind the run that is talking.
  const messageRuns = projection.runs.filter(({ id }) => id === last.runId);
  const fromEarlierRun = working && resolveActiveThreadRun({ runs: messageRuns }) === null;
  return speak("message", last.text, fromEarlierRun);
}

/**
 * Loads a thread's latest page to read out. It goes over HTTP because a subscription would count
 * as a viewer and keep the thread's provider session loaded. Null when it could not be loaded.
 */
export function createSpokenThreadReplyCommand<R, E>(
  runtime: Atom.AtomRuntime<
    EnvironmentRegistry.EnvironmentRegistry | ThreadSnapshotLoader.ThreadSnapshotLoader | R,
    E
  >,
) {
  return createEnvironmentCommand(runtime, {
    label: "environment-data:thread:spoken-reply",
    execute: Effect.fn("ThreadReply.load")(function* (input: {
      readonly threadId: ThreadId;
      readonly maxLength?: number;
    }) {
      const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
      const loader = yield* ThreadSnapshotLoader.ThreadSnapshotLoader;
      const prepared = yield* SubscriptionRef.get(supervisor.prepared);
      if (Option.isNone(prepared)) return null;
      const result = yield* loader.load(prepared.value, input.threadId);
      return result._tag === "present"
        ? spokenThreadReply(result.snapshot.projection, input.maxLength ?? MAX_SPOKEN_REPLY)
        : null;
    }),
  });
}
