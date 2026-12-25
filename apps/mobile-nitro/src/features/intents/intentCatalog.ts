import { isPickableProjectMember } from "@t3tools/client-runtime/state/project-grouping";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-list";
import { filterSearchableThreads } from "@t3tools/client-runtime/state/thread-search";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

/** Matches ios/ReactNitro/Intents/T3IntentCatalog.swift. */
export interface IntentCatalog {
  readonly updatedAt: string;
  readonly agents: {
    readonly needYou: ReadonlyArray<string>;
    readonly running: number;
    readonly failed: number;
  };
  readonly threads: ReadonlyArray<{
    readonly environmentId: string;
    readonly threadId: string;
    readonly title: string;
    readonly projectTitle?: string;
    readonly environmentLabel: string;
  }>;
  readonly projects: ReadonlyArray<{
    readonly environmentId: string;
    readonly projectId: string;
    readonly title: string;
    readonly environmentLabel: string;
  }>;
  readonly scheduledTasks: ReadonlyArray<{
    readonly environmentId: string;
    readonly taskId: string;
    readonly title: string;
    readonly environmentLabel: string;
  }>;
}

/** Siri and Shortcuts list these; more than this is noise in a picker. */
const MAX_THREADS = 50;
const NEEDS_YOU = new Set(["approval", "input", "request", "action"]);
const RUNNING = new Set(["working", "preparing"]);

export interface IntentCatalogSource {
  readonly labels: ReadonlyMap<EnvironmentId, string>;
  /** `agents` counts only these environments' threads; the others' statuses may be old. */
  readonly live: ReadonlySet<EnvironmentId>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projects: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly id: string;
    readonly title: string;
    readonly archivedAt?: string | null;
  }>;
  readonly scheduledTasks: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly id: string;
    readonly title: string;
  }>;
}

/** Threads on live environments by what Siri says about them, most recently updated first. */
export function groupAgentThreads(source: Pick<IntentCatalogSource, "live" | "threads">) {
  const needYou: EnvironmentThreadShell[] = [];
  const running: EnvironmentThreadShell[] = [];
  const failed: EnvironmentThreadShell[] = [];
  for (const thread of newestFirst(filterSearchableThreads(source.threads))) {
    if (!source.live.has(thread.environmentId)) continue;
    const status = resolveThreadListRowStatus(thread);
    if (NEEDS_YOU.has(status)) needYou.push(thread);
    else if (RUNNING.has(status)) running.push(thread);
    else if (status === "failed") failed.push(thread);
  }
  return { needYou, running, failed };
}

const newestFirst = (threads: ReadonlyArray<EnvironmentThreadShell>) =>
  threads.toSorted((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""));

export function buildIntentCatalog(
  source: IntentCatalogSource,
  now: Date,
): Omit<IntentCatalog, "updatedAt"> & { readonly updatedAt?: string } {
  const label = (environmentId: EnvironmentId) => source.labels.get(environmentId);
  const projectTitles = new Map(
    source.projects.map((project) => [`${project.environmentId}/${project.id}`, project.title]),
  );
  const threads = filterSearchableThreads(source.threads).filter(
    (thread) => label(thread.environmentId) !== undefined,
  );

  const { needYou, running, failed } = groupAgentThreads({ live: source.live, threads });

  return {
    updatedAt: now.toISOString(),
    agents: {
      needYou: needYou.map((thread) => thread.title),
      running: running.length,
      failed: failed.length,
    },
    threads: newestFirst(threads)
      .slice(0, MAX_THREADS)
      .map((thread) => {
        const projectTitle = projectTitles.get(`${thread.environmentId}/${thread.projectId}`);
        return {
          environmentId: thread.environmentId,
          threadId: thread.id,
          title: thread.title,
          ...(projectTitle === undefined ? {} : { projectTitle }),
          environmentLabel: label(thread.environmentId) ?? "",
        };
      }),
    projects: source.projects.flatMap((project) => {
      if (!isPickableProjectMember(project)) return [];
      const environmentLabel = label(project.environmentId);
      return environmentLabel === undefined
        ? []
        : [
            {
              environmentId: project.environmentId,
              projectId: project.id,
              title: project.title,
              environmentLabel,
            },
          ];
    }),
    scheduledTasks: source.scheduledTasks.flatMap((task) => {
      const environmentLabel = label(task.environmentId);
      return environmentLabel === undefined
        ? []
        : [
            {
              environmentId: task.environmentId,
              taskId: task.id,
              title: task.title,
              environmentLabel,
            },
          ];
    }),
  };
}
