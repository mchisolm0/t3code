import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { type EnvironmentCatalogState, enabledEnvironmentIds } from "./connections.ts";
import * as EnvironmentShells from "./environmentShells.ts";
import { EMPTY_SHELL_STATE, type EnvironmentShellState } from "./environmentShells.ts";
import { createRuntimeCommand } from "./runtime.ts";

export interface EnvironmentShellSummary {
  readonly hasSnapshot: boolean;
  readonly hasSynchronizingShell: boolean;
  readonly firstError: string | null;
}

const EMPTY_ENVIRONMENT_SHELL_SUMMARY: EnvironmentShellSummary = Object.freeze({
  hasSnapshot: false,
  hasSynchronizingShell: false,
  firstError: null,
});

const EMPTY_SERVER_CONFIGS: ReadonlyMap<EnvironmentId, ServerConfig> = new Map();

function shellSummariesEqual(
  left: EnvironmentShellSummary,
  right: EnvironmentShellSummary,
): boolean {
  return (
    left.hasSnapshot === right.hasSnapshot &&
    left.hasSynchronizingShell === right.hasSynchronizingShell &&
    left.firstError === right.firstError
  );
}

function mapsEqual<K, V>(left: ReadonlyMap<K, V>, right: ReadonlyMap<K, V>): boolean {
  if (left.size !== right.size) {
    return false;
  }
  for (const [key, value] of left) {
    if (right.get(key) !== value) {
      return false;
    }
  }
  return true;
}

export function createEnvironmentShellSummaryAtom(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly shellStateValueAtom: (environmentId: EnvironmentId) => Atom.Atom<EnvironmentShellState>;
  /** `createWorkspaceConnectionAtoms`'s machines that the workspace does not wait for. */
  readonly leftOutEnvironmentIdsAtom: Atom.Atom<ReadonlySet<EnvironmentId>>;
}) {
  let previousSummary = EMPTY_ENVIRONMENT_SHELL_SUMMARY;
  return Atom.make((get) => {
    let hasSnapshot = false;
    let hasSynchronizingShell = false;
    let firstError: string | null = null;

    for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      const state = get(input.shellStateValueAtom(environmentId));
      // Each retry leaves the shell synchronizing. A machine the workspace leaves out is not
      // waited for; its cached rows still count.
      if (!get(input.leftOutEnvironmentIdsAtom).has(environmentId)) {
        hasSynchronizingShell ||= state.status === "synchronizing";
        if (firstError === null) {
          firstError = Option.getOrNull(state.error)?.message ?? null;
        }
      }
      if (Option.isNone(state.snapshot)) {
        continue;
      }
      hasSnapshot = true;
    }

    const next: EnvironmentShellSummary = {
      hasSnapshot,
      hasSynchronizingShell,
      firstError,
    };
    if (shellSummariesEqual(previousSummary, next)) {
      return previousSummary;
    }
    previousSummary = next;
    return previousSummary;
  }).pipe(Atom.withLabel("environment-shell-summary"));
}

export function createEnvironmentServerConfigsAtom(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly serverConfigValueAtom: (environmentId: EnvironmentId) => Atom.Atom<ServerConfig | null>;
}) {
  let previousServerConfigs = EMPTY_SERVER_CONFIGS;
  return Atom.make((get) => {
    const next = new Map<EnvironmentId, ServerConfig>();
    for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      const config = get(input.serverConfigValueAtom(environmentId));
      if (config !== null) {
        next.set(environmentId, config);
      }
    }
    if (mapsEqual(previousServerConfigs, next)) {
      return previousServerConfigs;
    }
    previousServerConfigs = next;
    return previousServerConfigs;
  }).pipe(Atom.withLabel("environment-server-configs"));
}

/**
 * Every shell push replaces the state, so views that gate on load progress read these
 * primitives instead and stay put while threads stream.
 */
function createEnvironmentShellProgressAtoms(
  stateValueAtom: (environmentId: EnvironmentId) => Atom.Atom<EnvironmentShellState>,
) {
  return {
    statusAtom: Atom.family((environmentId: EnvironmentId) =>
      Atom.make((get) => get(stateValueAtom(environmentId)).status).pipe(
        Atom.withLabel(`environment-shell-status:${environmentId}`),
      ),
    ),
    hasSnapshotAtom: Atom.family((environmentId: EnvironmentId) =>
      Atom.make((get) => Option.isSome(get(stateValueAtom(environmentId)).snapshot)).pipe(
        Atom.withLabel(`environment-shell-has-snapshot:${environmentId}`),
      ),
    ),
  };
}

export function createEnvironmentShellAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentShells.EnvironmentShells | R, E>,
) {
  const stateAtom = Atom.family((environmentId: EnvironmentId) =>
    runtime.atom(
      Stream.unwrap(
        Effect.map(EnvironmentShells.EnvironmentShells, (shells) => shells.changes(environmentId)),
      ),
      {
        initialValue: EMPTY_SHELL_STATE,
      },
    ),
  );

  const stateValueAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      AsyncResult.getOrElse(get(stateAtom(environmentId)), () => EMPTY_SHELL_STATE),
    ).pipe(Atom.withLabel(`environment-shell-state-value:${environmentId}`)),
  );

  const { statusAtom, hasSnapshotAtom } = createEnvironmentShellProgressAtoms(stateValueAtom);

  return {
    stateAtom,
    stateValueAtom,
    commandHistoryAtom: Atom.family((id: EnvironmentId) =>
      Atom.make((get) => get(stateValueAtom(id)).commandHistory),
    ),
    statusAtom,
    hasSnapshotAtom,
  };
}

/**
 * Resolves true once the socket an environment's shell synchronized with answers, so the shell has
 * every update sent before that. A shell that reads as live is not proof: a suspended iOS app can
 * lose its socket without a close event, and the shell stays live while a new one connects.
 */
export function createConfirmLiveShellCommand<R, E>(
  runtime: Atom.AtomRuntime<
    EnvironmentRegistry.EnvironmentRegistry | EnvironmentShells.EnvironmentShells | R,
    E
  >,
) {
  const reconnect = Effect.gen(function* () {
    const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
    // A retry would restart an attempt that is still being set up.
    if ((yield* SubscriptionRef.get(supervisor.state)).phase !== "connecting") {
      yield* supervisor.retryNow;
    }
  });
  const confirm = Effect.fn("EnvironmentShell.confirmLive")(function* (
    environmentId: EnvironmentId,
  ) {
    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    const shells = yield* EnvironmentShells.EnvironmentShells;
    yield* registry.run(environmentId, reconnect);
    return yield* shells.changes(environmentId).pipe(
      Stream.map(({ status, commandHistory }) =>
        status === "live" ? commandHistory?.synchronizedSession : undefined,
      ),
      Stream.changes,
      Stream.switchMap((session) =>
        session === undefined ? Stream.empty : Stream.fromEffect(Effect.option(session.probe)),
      ),
      Stream.filter(Option.isSome),
      Stream.runHead,
      Effect.map(Option.isSome),
    );
  });
  return createRuntimeCommand(runtime, {
    label: "environment-data:shell:confirm-live",
    execute: (input: { readonly environmentId: EnvironmentId; readonly timeoutMs: number }) =>
      confirm(input.environmentId).pipe(
        Effect.timeoutOption(input.timeoutMs),
        Effect.map(Option.getOrElse(() => false)),
        Effect.catchTags({ EnvironmentNotRegisteredError: () => Effect.succeed(false) }),
      ),
  });
}

export {
  EMPTY_SHELL_STATE,
  type EnvironmentShellState,
  type EnvironmentShellStatus,
  type ShellCommandReceipt,
  shellSnapshotSequence,
  ShellSyncError,
} from "./environmentShells.ts";
export * as EnvironmentShells from "./environmentShells.ts";
export * from "./models.ts";
export * from "./shellCommands.ts";
export * from "./shellReducer.ts";
export * from "./shellPullRequests.ts";
export * as ShellSnapshotLoader from "./shellSnapshotHttp.ts";
export * from "./snapshots.ts";
export * from "./steadyShells.ts";
