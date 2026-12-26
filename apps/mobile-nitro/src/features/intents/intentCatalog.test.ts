import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { buildIntentCatalog } from "./intentCatalog.ts";

const mini = EnvironmentId.make("mini");
const laptop = EnvironmentId.make("laptop");

const project = (
  environmentId: EnvironmentId,
  id: string,
  overrides: Partial<EnvironmentProject> = {},
): EnvironmentProject => ({
  environmentId,
  id: ProjectId.make(id),
  title: id,
  workspaceRoot: `/${environmentId}/${id}`,
  repositoryIdentity: null,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

const repository = (name: string) => ({
  title: name,
  repositoryIdentity: {
    canonicalKey: `github.com/acme/${name}`,
    locator: { source: "git-remote" as const, remoteName: "origin", remoteUrl: name },
  },
});

const catalogProjects = (projects: ReadonlyArray<EnvironmentProject>) =>
  buildIntentCatalog(
    {
      labels: new Map([
        [mini, "Mac mini"],
        [laptop, "MacBook"],
      ]),
      live: new Set([mini, laptop]),
      threads: [],
      projects,
      startRank: ({ environmentId }) => (environmentId === mini ? 0 : 1),
      scheduledTasks: [],
    },
    new Date("2026-01-02T00:00:00Z"),
  ).projects;

describe("buildIntentCatalog", () => {
  it("offers only unarchived projects to Start Chat", () => {
    const projects = catalogProjects([
      project(mini, "active", { archivedAt: null }),
      project(mini, "archived", { archivedAt: "2026-01-01T00:00:00Z" }),
      project(mini, "legacy"),
    ]);

    expect(projects.map(({ projectId }) => projectId)).toEqual(["active", "legacy"]);
  });

  it("offers a project on several machines once, where a chat can best start", () => {
    const projects = catalogProjects([
      project(laptop, "app-laptop", { ...repository("app"), title: "Mobile QA" }),
      project(mini, "app-mini", repository("app")),
      project(laptop, "notes"),
      project(mini, "api", {
        ...repository("app"),
        repositoryIdentity: { ...repository("app").repositoryIdentity, rootPath: "/mini/app" },
        workspaceRoot: "/mini/app/api",
        title: "API",
      }),
    ]);

    expect(
      projects.flatMap(({ offered, projectId }) => (offered ? [projectId] : [])).toSorted(),
    ).toEqual(["api", "app-mini", "notes"]);
    // A shortcut saved with the other copy still finds its name.
    expect(projects).toContainEqual(
      expect.objectContaining({ projectId: "app-laptop", title: "Mobile QA" }),
    );
    const offered = projects.find(({ projectId }) => projectId === "app-mini");
    expect([offered?.title, ...(offered?.otherTitles ?? [])].toSorted()).toEqual([
      "Mobile QA",
      "app",
    ]);
  });
});
