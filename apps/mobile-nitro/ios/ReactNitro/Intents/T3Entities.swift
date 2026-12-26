import AppIntents
import Foundation

/// An entity Siri asks the user to pick.
nonisolated protocol SpokenChoice: AppEntity where ID == String {
  /// Stands for every choice Siri doesn't list.
  static var another: Self { get }
  static func recent() -> [Self]
  var title: String { get }
  var otherTitles: [String] { get }
}

extension IntentParameter {
  /// Siri reads every option aloud, so it lists a few and asks for the name of any other.
  func choose<Choice: SpokenChoice>(_ question: IntentDialog, name: IntentParameter<String?>)
    async throws -> Choice where Value == Choice?
  {
    let maxListed = 4
    let recent = Choice.recent()
    if recent.isEmpty { throw T3IntentError.failed("Open T3 Code once so Siri can learn your work.") }
    let listed = recent.count > maxListed + 1 ? recent.prefix(maxListed) + [.another] : recent[...]
    let choice = try await requestDisambiguation(among: Array(listed), dialog: question)
    if choice.id != Choice.another.id { return choice }

    let said = try await name.requestValue("What's it called?")
    let spoken = t3Letters(said)
    let names = { (choice: Choice) in ([choice.title] + choice.otherTitles).map(t3Letters) }
    let matches = recent.filter { names($0).contains { $0.contains(spoken) } }
    let exact = matches.filter { names($0).contains(spoken) }
    let found = Array((exact.isEmpty ? matches : exact).prefix(maxListed + 1))
    if found.isEmpty { throw T3IntentError.failed("Nothing in T3 Code is called \(said).") }
    return found.count == 1 ? found[0] : try await requestDisambiguation(among: found, dialog: question)
  }
}

nonisolated struct ThreadEntity: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Thread"
  static let defaultQuery = ThreadEntityQuery()

  let id: String
  let environmentId: String
  let threadId: String
  let title: String
  let detail: String

  init(_ thread: T3IntentCatalog.Thread) {
    id = T3EntityID.make(thread.environmentId, thread.threadId)
    environmentId = thread.environmentId
    threadId = thread.threadId
    detail = [thread.projectTitle, thread.environmentLabel].compactMap { $0 }.joined(separator: " · ")
    title = thread.title
  }

  var displayRepresentation: DisplayRepresentation {
    DisplayRepresentation(title: "\(title)", subtitle: "\(detail)")
  }
}

nonisolated struct ThreadEntityQuery: EntityStringQuery {
  func all() -> [ThreadEntity] { T3IntentCatalog.load().threads.map(ThreadEntity.init) }

  func entities(for identifiers: [ThreadEntity.ID]) async throws -> [ThreadEntity] {
    T3EntityID.resolve(identifiers, known: all() + [.another]) {
      ThreadEntity(
        T3IntentCatalog.Thread(environmentId: $0, threadId: $1, title: "Thread", environmentLabel: ""))
    }
  }

  func entities(matching string: String) async throws -> [ThreadEntity] {
    all().filter { t3Matches(string, $0.title, $0.detail) }
  }

  func suggestedEntities() async throws -> [ThreadEntity] { all() }
}

@available(iOS 18.0, *)
extension ThreadEntity: IndexedEntity {}

extension ThreadEntity: SpokenChoice {
  static let another = ThreadEntity(
    T3IntentCatalog.Thread(environmentId: "", threadId: "", title: "Another thread", environmentLabel: ""))
  static func recent() -> [ThreadEntity] { ThreadEntityQuery().all() }
  var otherTitles: [String] { [] }
}

nonisolated struct ProjectEntity: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Project"
  static let defaultQuery = ProjectEntityQuery()

  let id: String
  let environmentId: String
  let projectId: String
  let title: String
  let otherTitles: [String]
  let environmentLabel: String

  init(_ project: T3IntentCatalog.Project) {
    id = T3EntityID.make(project.environmentId, project.projectId)
    environmentId = project.environmentId
    projectId = project.projectId
    title = project.title
    otherTitles = project.otherTitles ?? []
    environmentLabel = project.environmentLabel
  }

  var displayRepresentation: DisplayRepresentation {
    DisplayRepresentation(title: "\(title)", subtitle: "\(environmentLabel)")
  }
}

nonisolated struct ProjectEntityQuery: EntityStringQuery {
  /// One per project. A saved shortcut may use a copy on another machine.
  func offered() -> [ProjectEntity] {
    T3IntentCatalog.load().projects.filter { $0.offered ?? true }.map(ProjectEntity.init)
  }

  func entities(for identifiers: [ProjectEntity.ID]) async throws -> [ProjectEntity] {
    T3EntityID.resolve(
      identifiers, known: T3IntentCatalog.load().projects.map(ProjectEntity.init) + [.another]
    ) {
      ProjectEntity(
        T3IntentCatalog.Project(environmentId: $0, projectId: $1, title: "Project", environmentLabel: ""))
    }
  }

  func entities(matching string: String) async throws -> [ProjectEntity] {
    offered().filter {
      t3Matches(string, $0.title, $0.environmentLabel)
        || $0.otherTitles.contains { t3Matches(string, $0) }
    }
  }

  func suggestedEntities() async throws -> [ProjectEntity] { offered() }
}

extension ProjectEntity: SpokenChoice {
  static let another = ProjectEntity(
    T3IntentCatalog.Project(environmentId: "", projectId: "", title: "Another project", environmentLabel: ""))
  static func recent() -> [ProjectEntity] { ProjectEntityQuery().offered() }
}

nonisolated struct ScheduledTaskEntity: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Scheduled Task"
  static let defaultQuery = ScheduledTaskEntityQuery()

  let id: String
  let environmentId: String
  let taskId: String
  let title: String
  let environmentLabel: String

  init(_ task: T3IntentCatalog.ScheduledTask) {
    id = T3EntityID.make(task.environmentId, task.taskId)
    environmentId = task.environmentId
    taskId = task.taskId
    title = task.title
    environmentLabel = task.environmentLabel
  }

  var displayRepresentation: DisplayRepresentation {
    DisplayRepresentation(title: "\(title)", subtitle: "\(environmentLabel)")
  }
}

nonisolated struct ScheduledTaskEntityQuery: EntityStringQuery {
  private func all() -> [ScheduledTaskEntity] {
    T3IntentCatalog.load().scheduledTasks.map(ScheduledTaskEntity.init)
  }

  func entities(for identifiers: [ScheduledTaskEntity.ID]) async throws -> [ScheduledTaskEntity] {
    T3EntityID.resolve(identifiers, known: all()) {
      ScheduledTaskEntity(
        T3IntentCatalog.ScheduledTask(environmentId: $0, taskId: $1, title: "Scheduled task", environmentLabel: ""))
    }
  }

  func entities(matching string: String) async throws -> [ScheduledTaskEntity] {
    all().filter { t3Matches(string, $0.title, $0.environmentLabel) }
  }

  func suggestedEntities() async throws -> [ScheduledTaskEntity] { all() }
}
