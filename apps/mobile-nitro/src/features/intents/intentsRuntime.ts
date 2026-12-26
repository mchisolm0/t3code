import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import {
  buildHomeProjectScopes,
  findHomeProjectScope,
} from "@t3tools/client-runtime/state/home-project-scopes";
import { projectHasReadyProvider } from "@t3tools/client-runtime/state/new-thread-project";
import { isPickableProjectMember } from "@t3tools/client-runtime/state/project-grouping";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { createConfirmLiveShellCommand } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { createSpokenThreadReplyCommand } from "@t3tools/client-runtime/state/thread-reply";
import { resolveThreadRequest } from "@t3tools/client-runtime/state/thread-status";
import {
  EnvironmentId,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg, part, plural } from "gt-i18n";
import { Platform } from "nitro-ui-core";

import { connectionAtomRuntime } from "../../connection/runtime.ts";
import { m } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { currentAppState } from "../../platform/deviceSignals.ts";
import { randomUUID, t3Platform } from "../../platform/native.ts";
import {
  environmentCatalog,
  environmentPresentations,
  environmentShell,
} from "../../state/environments.ts";
import { startCloudAccount } from "../../state/cloud.ts";
import { startNewChat } from "../../state/newChat.ts";
import { readThreadCanSteer } from "../../state/threadRun.ts";
import { preferencesAtom, readPreferences } from "../../state/preferences.ts";
import { waitForProject } from "../../state/projects.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { threadOutboxAtom } from "../../state/threadOutbox.ts";
import {
  connectedEnvironmentIdsAtom,
  environmentOperateScopesAtom,
  environmentServerConfigsAtom,
  threadShellSyncAtom,
  workspaceConnections,
} from "../../state/threadList.ts";
import { vcsEnvironment } from "../../state/vcs.ts";
import {
  environmentProjects,
  environmentThreadDetails,
  environmentThreadShells,
  sendMessage,
} from "../../state/threads.ts";
import {
  buildIntentCatalog,
  groupAgentThreads,
  type IntentCatalogSource,
} from "./intentCatalog.ts";

const CATALOG_PUBLISH_DELAY_MS = 1_000;
/** Siri waits in silence, so an environment that has not answered by then counts as unreachable. */
const ANSWER_WITHIN_MS = 10_000;
/** How long a machine that is often offline can hold up the answer of one that is not. */
const LAPTOP_ANSWER_WITHIN_MS = 3_000;
/** Check Agents says what this many threads are doing, and only names the rest. */
const MAX_DESCRIBED_THREADS = 3;
const MAX_DESCRIPTION = 200;
const DESCRIBE_WITHIN_MS = 4_000;
/**
 * Past `expiresAt`, which allows a chat to be saved until then. Ends before the native 25 s
 * timeout, or a saved chat would be reported as failed and retried.
 */
const DELIVER_AFTER_EXPIRY_MS = 8_000;

const confirmLiveShell = createConfirmLiveShellCommand(connectionAtomRuntime);
const spokenThreadReply = createSpokenThreadReplyCommand(connectionAtomRuntime);

type ThreadRef = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

const catalogSourceAtom = Atom.make((get): IntentCatalogSource => {
  const labels = new Map<EnvironmentId, string>();
  const live = new Set<EnvironmentId>();
  const scheduledTasks: Array<IntentCatalogSource["scheduledTasks"][number]> = [];
  for (const [environmentId, presentation] of get(environmentPresentations.presentationsAtom)) {
    labels.set(environmentId, presentation.entry.target.label);
    if (presentation.connection.phase !== "connected") continue;
    if (get(environmentShell.statusAtom(environmentId)) === "live") live.add(environmentId);
    const tasks = get(serverEnvironment.scheduledTasksLive({ environmentId, input: {} }));
    if (!AsyncResult.isSuccess(tasks)) continue;
    for (const task of tasks.value.tasks) {
      scheduledTasks.push({ environmentId, id: task.id, title: task.title });
    }
  }
  const connected = new Set(get(connectedEnvironmentIdsAtom));
  const operateScopes = get(environmentOperateScopesAtom);
  const configs = get(environmentServerConfigsAtom);
  return {
    labels,
    live,
    threads: get(environmentThreadShells.threadShellsAtom),
    projects: get(environmentProjects.projectsAtom),
    projectGroupingMode: get(preferencesAtom).projectGroupingMode,
    // Siri may start the chat long after this, so a machine that is always on goes first.
    startRank: ({ environmentId, id }) => {
      const config = configs.get(environmentId);
      const ready = projectHasReadyProvider(
        connected.has(environmentId) && operateScopes.get(environmentId)?.canOperate === true,
        config,
        id,
      );
      if (ready === null) return 2;
      if (!ready) return 3;
      return config?.environment.alwaysOn === false ? 1 : 0;
    },
    scheduledTasks,
  };
}).pipe(Atom.withLabel("nitro:intent-catalog-source"));

const IntentRequest = Schema.Union([
  Schema.Struct({ action: Schema.Literal("checkAgents") }),
  Schema.Struct({
    action: Schema.Literal("readReply"),
    environmentId: EnvironmentId,
    threadId: ThreadId,
  }),
  Schema.Struct({
    action: Schema.Literal("openThread"),
    environmentId: EnvironmentId,
    threadId: ThreadId,
  }),
  Schema.Struct({
    action: Schema.Literal("sendMessage"),
    environmentId: EnvironmentId,
    threadId: ThreadId,
    text: Schema.String,
  }),
  Schema.Struct({
    action: Schema.Literal("newChat"),
    environmentId: EnvironmentId,
    projectId: ProjectId,
    /** The user named the project, not a machine, so any machine's copy will do. */
    anyCopy: Schema.optionalKey(Schema.Literal("true")),
    text: Schema.String,
  }),
  Schema.Struct({
    action: Schema.Literal("runScheduledTask"),
    environmentId: EnvironmentId,
    taskId: ScheduledTaskId,
  }),
]);
type IntentRequest = typeof IntentRequest.Type;
const decodeEnvelope = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.String,
      expiresAt: Schema.optionalKey(Schema.Finite),
      request: IntentRequest,
    }),
  ),
);

interface AgentRow {
  readonly title: string;
  readonly detail?: string;
}

interface AgentGroup {
  readonly status: "needsYou" | "running" | "failed";
  readonly heading: string;
  readonly rows: ReadonlyArray<AgentRow>;
}

interface Reply {
  readonly ok: boolean;
  readonly message?: string;
  /** What Siri says in place of `message` when it shows `agents` on screen. */
  readonly summary?: string;
  readonly agents?: ReadonlyArray<AgentGroup>;
  /** Which machines `agents` leaves out. */
  readonly unreachable?: string;
}

/** Resolves once `atom` holds a value; a cold launch has none until its environment loads. */
function waitForValue<A>(atom: Atom.Atom<A | null>, timeoutMs = 15_000): Promise<A | null> {
  const current = appAtomRegistry.get(atom);
  if (current !== null) return Promise.resolve(current);
  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      unsubscribe();
      resolve(null);
    }, timeoutMs);
    const unsubscribe = appAtomRegistry.subscribe(atom, (value) => {
      if (value === null) return;
      clearTimeout(timeout);
      unsubscribe();
      resolve(value);
    });
  });
}

/** Whether the environment answers and its thread list has every update sent before that. */
async function waitUntilLive(environmentId: EnvironmentId): Promise<boolean> {
  const confirmed = await runAtomCommand(
    appAtomRegistry,
    confirmLiveShell,
    { environmentId, timeoutMs: ANSWER_WITHIN_MS },
    { reportFailure: false },
  );
  return confirmed._tag === "Success" && confirmed.value;
}

interface ProjectRef {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

/** `picked`, or the first of its copies on other machines to answer when `picked`'s does not. */
async function findLiveCopy(picked: ProjectRef): Promise<ProjectRef | null> {
  const pickedLive = waitUntilLive(picked.environmentId);
  // A cold launch has no copies until it reads the saved projects.
  await Promise.race([pickedLive, waitForProject(picked, LAPTOP_ANSWER_WITHIN_MS)]);
  const scope = findHomeProjectScope(
    buildHomeProjectScopes(
      {
        projects: appAtomRegistry.get(environmentProjects.projectsAtom),
        environmentId: null,
        projectGroupingMode: readPreferences().projectGroupingMode,
      },
      m,
    ),
    `${picked.environmentId}:${picked.projectId}`,
  );
  const others = (scope?.projects ?? []).filter(
    (project) => isPickableProjectMember(project) && project.environmentId !== picked.environmentId,
  );
  // Rejecting lets `Promise.any` pass over a machine that does not answer.
  const answered = async (live: Promise<boolean>, ref: ProjectRef) => {
    if (await live) return ref;
    throw new Error("No answer");
  };
  const headStart = Promise.race([
    pickedLive,
    new Promise<false>((resolve) => setTimeout(() => resolve(false), LAPTOP_ANSWER_WITHIN_MS)),
  ]);
  return Promise.any([
    answered(pickedLive, picked),
    ...others.map(async ({ environmentId, id }) => {
      const live = waitUntilLive(environmentId);
      await headStart;
      return answered(live, { environmentId, projectId: id });
    }),
  ]).catch(() => null);
}

/** A background launch has no catalog until storage is read. */
async function readCatalog() {
  // Shares a load that runs or succeeded. A failed one is otherwise retried only in the foreground.
  void startCloudAccount().catch(() => undefined);
  await waitForValue(
    Atom.map(environmentCatalog.catalogValueAtom, ({ isReady }) => (isReady ? true : null)),
    ANSWER_WITHIN_MS,
  );
  return appAtomRegistry.get(environmentCatalog.catalogValueAtom);
}

/** Siri drops line breaks, so a line without an end runs into the next thread's title. */
const spokenLine = (line: string) => (/[.!?:;…。！？：]$/.test(line) ? line : `${line}.`);

const spokenRow = ({ title, detail }: AgentRow) =>
  spokenLine(detail === undefined ? title : `${title}: ${detail}`);

/** The thread's question or what it is doing, when that loads in time. */
async function describeThread(thread: EnvironmentThreadShell): Promise<string | undefined> {
  const outcome = await Promise.race([
    runAtomCommand(
      appAtomRegistry,
      spokenThreadReply,
      {
        environmentId: thread.environmentId,
        input: { threadId: thread.id, maxLength: MAX_DESCRIPTION },
      },
      { reportFailure: false },
    ),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), DESCRIBE_WITHIN_MS)),
  ]);
  const reply = outcome?._tag === "Success" ? outcome.value : null;
  if (reply === null || reply.kind === "none" || reply.text === "") return undefined;
  // A guest's message or a subagent's question is not in this thread's reply, and a queued run has
  // said nothing, so an older message would pass for either.
  const request = resolveThreadRequest(thread);
  const relevant =
    reply.kind !== "message" || request === "action" || (request === null && reply.current);
  return relevant ? reply.text : undefined;
}

/** Not ok when no environment answers; the intent then says what it last knew. */
async function describeAgents(): Promise<Reply> {
  const environmentIds = [...enabledEnvironmentIds(await readCatalog())];
  const live = new Set<EnvironmentId>();
  const unanswered = () =>
    appAtomRegistry
      .get(workspaceConnections.environmentsAtom)
      .filter(
        ({ environmentId }) => environmentIds.includes(environmentId) && !live.has(environmentId),
      );
  const everyAnswer = Promise.all(
    environmentIds.map(async (id) => {
      if (await waitUntilLive(id)) live.add(id);
    }),
  );
  // Rechecked because a machine reads as offline only once its old socket has failed a probe.
  await new Promise<void>((resolve) => {
    const laptopsDueAt = Date.now() + LAPTOP_ANSWER_WITHIN_MS;
    const finish = () => {
      clearInterval(recheck);
      resolve();
    };
    const recheck = setInterval(() => {
      if (
        Date.now() >= laptopsDueAt &&
        live.size > 0 &&
        unanswered().every(({ isExpectedOffline }) => isExpectedOffline)
      ) {
        finish();
      }
    }, 250);
    void everyAnswer.then(finish);
  });
  if (live.size === 0) return { ok: false };

  const { needYou, running, failed } = groupAgentThreads({
    threads: appAtomRegistry.get(environmentThreadShells.threadShellsAtom),
    live,
  });
  const active = [...needYou, ...running];
  const described = await Promise.all(active.slice(0, MAX_DESCRIBED_THREADS).map(describeThread));
  const rows = active.map(({ title }, index): AgentRow => {
    const detail = described[index];
    return detail === undefined ? { title } : { title, detail };
  });
  const groups: AgentGroup[] = [];
  if (needYou.length > 0) {
    const count = needYou.length;
    groups.push({
      heading: m(
        msg`${plural({ count }, { one: part`${{ count }} thread needs you`, other: part`${{ count }} threads need you` })}.`,
      ),
      status: "needsYou",
      rows: rows.slice(0, count),
    });
  }
  if (running.length > 0) {
    const count = running.length;
    groups.push({
      heading: m(
        msg`${plural({ count }, { one: part`${{ count }} agent is running`, other: part`${{ count }} agents are running` })}.`,
      ),
      status: "running",
      rows: rows.slice(needYou.length),
    });
  }
  if (failed.length > 0) {
    const count = failed.length;
    groups.push({
      heading: m(
        msg`${plural({ count }, { one: part`${{ count }} thread failed`, other: part`${{ count }} threads failed` })}.`,
      ),
      status: "failed",
      rows: failed.map(({ title }) => ({ title })),
    });
  }
  // Names laptops too: one that is awake but slow to connect can have an agent that waits.
  const labels = unanswered()
    .map(({ environmentLabel }) => environmentLabel)
    .join(", ");
  const unreachable =
    labels === ""
      ? undefined
      : m(msg`${{ product: "T3 Code" }} couldn't reach ${{ unreachable: labels }}.`);
  const idle = groups.length === 0 ? [m(msg("No agents are running."))] : [];
  const missing = unreachable === undefined ? [] : [unreachable];
  return {
    ok: true,
    message: [
      ...idle,
      ...groups.flatMap(({ heading, rows }) => [heading, ...rows.map(spokenRow)]),
      ...missing,
    ].join(" "),
    summary: [...idle, ...groups.map(({ heading }) => heading), ...missing].join(" "),
    agents: groups,
    ...(unreachable !== undefined && { unreachable }),
  };
}

async function describeReply(ref: ThreadRef): Promise<Reply> {
  const unavailable: Reply = {
    ok: false,
    message: m(msg("That thread didn't load. Check that its environment is connected.")),
  };
  await readCatalog();
  if (!(await waitUntilLive(ref.environmentId))) return unavailable;
  const outcome = await runAtomCommand(appAtomRegistry, spokenThreadReply, {
    environmentId: ref.environmentId,
    input: { threadId: ref.threadId },
  });
  if (outcome._tag === "Failure" || outcome.value === null) return unavailable;
  const reply = outcome.value;
  const { title } = reply;
  if (reply.kind === "none") {
    return {
      ok: true,
      message: reply.working
        ? m(msg`${{ title }} is working and hasn't replied yet.`)
        : m(msg`${{ title }} hasn't replied yet.`),
    };
  }
  const { text } = reply;
  const spoken = (() => {
    switch (reply.kind) {
      case "question":
        return m(msg`${{ title }} is asking: ${{ text }}`);
      case "approval":
        return text === ""
          ? m(msg`${{ title }} needs your approval.`)
          : m(msg`${{ title }} needs your approval: ${{ text }}`);
      case "message":
        if (text === "") {
          return m(
            msg`The latest message from ${{ title }} can't be read aloud. Open ${{ product: "T3 Code" }} to see it.`,
          );
        }
        return reply.working
          ? m(msg`${{ title }} is still working. Its latest message: ${{ text }}`)
          : m(msg`${{ title }} says: ${{ text }}`);
    }
  })();
  return {
    ok: true,
    message: reply.shortened
      ? `${spoken} ${m(msg`The rest is in ${{ product: "T3 Code" }}.`)}`
      : spoken,
  };
}

/** iOS suspends a background launch once the intent returns, so the chat has to be out by then. */
async function waitForDelivery(
  threadId: ThreadId,
  timeoutMs: number,
): Promise<"sent" | "waiting" | string> {
  const settled = Atom.make((get) => {
    const chat = get(threadOutboxAtom).find((entry) => entry.threadId === threadId);
    return chat === undefined ? "sent" : (chat.failure ?? null);
  });
  return (await waitForValue(settled, timeoutMs)) ?? "waiting";
}

const threadTitle = (ref: ThreadRef) =>
  appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref))?.title ?? "";

// Waiting on a thread or project can outlast the system's patience; a late mutation would run
// after Siri or Shortcuts reported failure, and a retry would run it twice.
const expiredReply = (): Reply => ({
  ok: false,
  message: m(msg("That took too long, so T3 Code didn't do it. Try again.")),
});

async function perform(request: IntentRequest, expiresAt: number | undefined): Promise<Reply> {
  const expired = () => expiresAt !== undefined && Date.now() >= expiresAt;
  switch (request.action) {
    case "checkAgents":
      return describeAgents();
    case "readReply":
      return describeReply(request);
    case "openThread": {
      openAppLink({ kind: "thread", ...request });
      return { ok: true };
    }
    case "sendMessage": {
      const ref = { environmentId: request.environmentId, threadId: request.threadId };
      openAppLink({ kind: "thread", ...ref });
      if ((await waitForValue(environmentThreadDetails.threadAtom(ref))) === null) {
        return {
          ok: false,
          message: m(msg("That thread didn't load. Check that its environment is connected.")),
        };
      }
      if (expired()) return expiredReply();
      const outcome = await sendMessage({
        ...ref,
        text: request.text,
        canSteer: readThreadCanSteer(ref),
      });
      if (outcome?._tag === "Failure") {
        return { ok: false, message: String(squashAtomCommandFailure(outcome)) };
      }
      return { ok: true, message: m(msg`Sent to ${{ title: threadTitle(ref) }}.`) };
    }
    case "newChat": {
      const projectUnavailable: Reply = {
        ok: false,
        message: m(msg("That project didn't load. Check that its environment is connected.")),
      };
      // The project's branches are read over the socket, which a resumed app can hold dead.
      await readCatalog();
      let target: ProjectRef = request;
      if (request.anyCopy !== undefined) {
        const copy = await findLiveCopy(request);
        if (copy === null) return projectUnavailable;
        target = copy;
      } else if (!(await waitUntilLive(request.environmentId))) return projectUnavailable;
      const { environmentId, projectId } = target;
      const [project, config] = await Promise.all([
        waitForProject(target),
        waitForValue(serverEnvironment.configValueAtom(environmentId)),
      ]);
      if (project === null || config === null) return projectUnavailable;
      // Siri showed the picked machine, so say when the chat is on another.
      const projectName =
        environmentId === request.environmentId
          ? project.title
          : `${project.title} (${config.environment.label})`;
      // The composer reads the project's refs first; without them a non-Git project could get
      // its default worktree mode.
      const refs = await waitForValue(
        Atom.map(
          vcsEnvironment.listRefs({
            environmentId,
            input: { cwd: project.workspaceRoot, limit: 100 },
          }),
          (result) => (AsyncResult.isSuccess(result) ? result.value : null),
        ),
      );
      // Like the composer, don't guess the workspace mode without the branches.
      if (refs === null) {
        return {
          ok: false,
          message: m(msg("T3 Code couldn't read the project's branches. Try again.")),
        };
      }
      if (expired()) return expiredReply();
      const threadId = ThreadId.make(randomUUID());
      const started = await startNewChat({
        draft: {
          threadId,
          environmentId,
          projectId,
          workspaceMode: null,
          baseBranch: null,
          startFromOrigin: null,
          repositories: null,
        },
        text: request.text,
        attachments: [],
        currentBranch: refs.refs.find((branch) => !branch.isRemote && branch.current)?.name ?? null,
        isGitRepo: refs.isRepo,
        // As in the composer before it lists the folders: the server plans the worktree.
        tracksGitRepositories: (project.trackedFolders?.length ?? 0) > 0,
      });
      if (started.failure !== null) return { ok: false, message: started.failure };
      if (currentAppState() === "background") {
        const delivery = await waitForDelivery(
          threadId,
          Math.max(0, (expiresAt ?? Date.now()) + DELIVER_AFTER_EXPIRY_MS - Date.now()),
        );
        if (delivery === "waiting") {
          return {
            ok: true,
            message: m(
              msg`Saved a chat in ${{ project: projectName }}. Open ${{ product: "T3 Code" }} to start it.`,
            ),
          };
        }
        return delivery === "sent"
          ? { ok: true, message: m(msg`Started a chat in ${{ project: projectName }}.`) }
          : { ok: false, message: delivery };
      }
      if (!started.queued) openAppLink({ kind: "thread", environmentId, threadId });
      return {
        ok: true,
        message: started.queued
          ? m(
              msg`Saved a chat in ${{ project: projectName }}. It starts when the environment connects.`,
            )
          : m(msg`Started a chat in ${{ project: projectName }}.`),
      };
    }
    case "runScheduledTask": {
      if (expired()) return expiredReply();
      const outcome = await runAtomCommand(appAtomRegistry, serverEnvironment.runScheduledTaskNow, {
        environmentId: request.environmentId,
        input: { id: request.taskId },
      });
      if (outcome._tag === "Failure") {
        return { ok: false, message: String(squashAtomCommandFailure(outcome)) };
      }
      return { ok: true, message: m(msg`Started ${{ title: outcome.value.task.title }}.`) };
    }
  }
}

/**
 * Answers App Intents (iOS) and Home Screen widget buttons (both platforms), and publishes the
 * iOS intent pickers' catalog. Installed at launch for the life of the process, not from a
 * component: Siri starts the app in the background, where no scene ever mounts the root.
 */
export function installAppIntents(): void {
  const platform = t3Platform();
  platform.setIntentListener((envelopeJson) => {
    const envelope = decodeEnvelope(envelopeJson);
    if (envelope._tag === "None") return;
    const { id, expiresAt, request } = envelope.value;
    void perform(request, expiresAt)
      .catch(() => ({ ok: false, message: m(msg("T3 Code couldn't do that.")) }))
      .then((reply) => platform.resolveIntent(id, JSON.stringify(reply)));
  });

  if (Platform.OS !== "ios") return;

  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastJson: string | undefined;
  const publish = () => {
    timer = undefined;
    // `updatedAt` dates the status, so a launch that reaches no environment keeps the last one.
    const catalogState = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
    const source = appAtomRegistry.get(catalogSourceAtom);
    const hasEnvironments = !enabledEnvironmentIds(catalogState).next().done;
    if (!catalogState.isReady || (hasEnvironments && source.live.size === 0)) return;
    const { updatedAt: _ignored, ...catalog } = buildIntentCatalog(source, new Date());
    // Only content changes count; the timestamp alone would republish on every tick.
    const json = JSON.stringify(catalog);
    if (json === lastJson) return;
    lastJson = json;
    platform.setIntentCatalog(JSON.stringify({ ...catalog, updatedAt: new Date().toISOString() }));
  };
  const schedule = () => {
    timer ??= setTimeout(publish, CATALOG_PUBLISH_DELAY_MS);
  };
  appAtomRegistry.subscribe(catalogSourceAtom, schedule);
  appAtomRegistry.subscribe(threadShellSyncAtom, schedule, { immediate: true });
}
