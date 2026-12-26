import {
  buildHomeProjectScopes,
  sortHomeProjectScopes,
} from "@t3tools/client-runtime/state/home-project-scopes";
import {
  isPickableProjectMember,
  pickableProjectGroups,
  selectGroupDefaultProject,
} from "@t3tools/client-runtime/state/project-grouping";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-list";
import { filterSearchableThreads } from "@t3tools/client-runtime/state/thread-search";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { m, type MessageResolver } from "../../i18n/messages.ts";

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
  /** Recent first. Only `offered` ones are listed; the rest name projects saved shortcuts use. */
  readonly projects: ReadonlyArray<{
    readonly environmentId: string;
    readonly projectId: string;
    readonly title: string;
    readonly environmentLabel: string;
    readonly offered: boolean;
    /** What the project is called on its machines, when that differs from `title`. */
    readonly otherTitles: ReadonlyArray<string>;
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
  readonly projects: ReadonlyArray<EnvironmentProject>;
  /** Orders a project's copies by how likely a chat is to start there; lowest first. */
  readonly startRank: (project: EnvironmentProject) => number;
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

/**
 * Each group holds one project's copies on every machine. Not the app's own grouping, which can put
 * different folders of a repository together; a chat must not start in another one.
 */
export const groupProjectCopies = (
  projects: ReadonlyArray<EnvironmentProject>,
  resolve: MessageResolver = m,
) =>
  buildHomeProjectScopes(
    { projects, environmentId: null, projectGroupingMode: "repository_path" },
    resolve,
  );

/** One offered copy per project, so Siri doesn't list each machine's. */
function offeredProjects(
  source: IntentCatalogSource,
  resolve: MessageResolver,
): IntentCatalog["projects"] {
  const scopes = pickableProjectGroups(
    sortHomeProjectScopes({
      scopes: groupProjectCopies(
        source.projects.filter(({ environmentId }) => source.labels.has(environmentId)),
        resolve,
      ),
      threads: source.threads,
      pendingTasks: [],
      projectSortOrder: "updated_at",
    }),
  );
  return scopes.flatMap((scope) => {
    const copies = scope.projects.filter(isPickableProjectMember);
    const best = Math.min(...copies.map(source.startRank));
    const offered = selectGroupDefaultProject(
      copies.filter((project) => source.startRank(project) === best),
    );
    const titles = new Set(copies.map(({ title }) => title));
    titles.delete(scope.title);
    return copies.map((project) => ({
      environmentId: project.environmentId,
      projectId: project.id,
      title: project === offered ? scope.title : project.title,
      environmentLabel: source.labels.get(project.environmentId) ?? "",
      offered: project === offered,
      otherTitles: project === offered ? [...titles] : [],
    }));
  });
}

export function buildIntentCatalog(
  source: IntentCatalogSource,
  now: Date,
  resolve: MessageResolver = m,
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
    projects: offeredProjects({ ...source, threads }, resolve),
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
