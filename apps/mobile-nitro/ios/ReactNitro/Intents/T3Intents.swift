import AppIntents
import Foundation
import SwiftUI

// Only the app's JS runtime holds the connection. Without `openAppWhenRun` the system launches the
// app in the background to run an intent, where no scene connects.

struct OpenThreadIntent: OpenIntent {
  static let title: LocalizedStringResource = "Open Thread"
  static let openAppWhenRun = true

  @Parameter(title: "Thread") var target: ThreadEntity

  func perform() async throws -> some IntentResult {
    _ = try await T3IntentDispatch.perform([
      "action": "openThread",
      "environmentId": target.environmentId,
      "threadId": target.threadId,
    ])
    return .result()
  }
}

struct SendMessageIntent: AppIntent {
  static let title: LocalizedStringResource = "Send Message to Agent"
  static let description = IntentDescription("Send a message to an agent's thread in T3 Code.")
  static let openAppWhenRun = true
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  @Parameter(title: "Thread") var thread: ThreadEntity
  @Parameter(title: "Message", inputOptions: String.IntentInputOptions(multiline: true))
  var message: String

  static var parameterSummary: some ParameterSummary {
    Summary("Send \(\.$message) to \(\.$thread)")
  }

  func perform() async throws -> some IntentResult & ProvidesDialog {
    if message.allSatisfy(\.isWhitespace) { throw $message.needsValueError() }
    let reply = try await T3IntentDispatch.perform([
      "action": "sendMessage",
      "environmentId": thread.environmentId,
      "threadId": thread.threadId,
      "text": message,
    ])
    return .result(dialog: "\(reply ?? "Sent.")")
  }
}

struct NewChatIntent: AppIntent {
  static let title: LocalizedStringResource = "Start Chat"
  static let description = IntentDescription("Start a new agent chat in a T3 Code project.")
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  // Optional so that `perform` asks for them: Siri lists every project for a required one.
  @Parameter(title: "Project") var project: ProjectEntity?
  @Parameter(title: "Message", inputOptions: String.IntentInputOptions(multiline: true))
  var message: String?
  @Parameter(title: "Project Name") var projectName: String?

  static var parameterSummary: some ParameterSummary {
    Summary("Start a chat in \(\.$project) with \(\.$message)")
  }

  func perform() async throws -> some IntentResult & ProvidesDialog {
    var project = project
    let asks = project == nil
    if asks { project = try await $project.choose("Which project?", name: $projectName) }
    guard let project else { throw $project.needsValueError() }
    var message = message ?? ""
    while message.allSatisfy(\.isWhitespace) {
      message = try await $message.requestValue("What should the agent do?")
    }
    var request = [
      "action": "newChat",
      "environmentId": project.environmentId,
      "projectId": project.projectId,
      "text": message,
    ]
    // A saved shortcut names a machine's copy; a spoken answer names only the project.
    if asks { request["anyCopy"] = "true" }
    let reply = try await T3IntentDispatch.perform(request)
    return .result(dialog: "\(reply ?? "Started.")")
  }
}

struct RunScheduledTaskIntent: AppIntent {
  static let title: LocalizedStringResource = "Run Scheduled Task"
  static let description = IntentDescription("Run a T3 Code scheduled task now.")
  static let openAppWhenRun = true
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  @Parameter(title: "Task") var task: ScheduledTaskEntity

  static var parameterSummary: some ParameterSummary {
    Summary("Run \(\.$task)")
  }

  func perform() async throws -> some IntentResult & ProvidesDialog {
    let reply = try await T3IntentDispatch.perform([
      "action": "runScheduledTask",
      "environmentId": task.environmentId,
      "taskId": task.taskId,
    ])
    return .result(dialog: "\(reply ?? "Started.")")
  }
}

/// Reads out what an agent last said, or what it is waiting for.
struct ReadReplyIntent: AppIntent {
  static let title: LocalizedStringResource = "Read Agent's Reply"
  static let description = IntentDescription(
    "Hear the last message from an agent's thread in T3 Code, or the question it is asking.")
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  // Optional so that `perform` asks for it: Siri lists every thread for a required one.
  @Parameter(title: "Thread") var thread: ThreadEntity?
  @Parameter(title: "Thread Name") var threadName: String?

  static var parameterSummary: some ParameterSummary {
    Summary("Read the reply in \(\.$thread)")
  }

  func perform() async throws -> some IntentResult & ProvidesDialog & ReturnsValue<String> {
    var thread = thread
    if thread == nil { thread = try await $thread.choose("Which thread?", name: $threadName) }
    guard let thread else { throw $thread.needsValueError() }
    let reply = try await T3IntentDispatch.perform([
      "action": "readReply",
      "environmentId": thread.environmentId,
      "threadId": thread.threadId,
    ])
    return .result(value: reply ?? "", dialog: "\(reply ?? "")")
  }
}

/// Asks the environments, and falls back to the catalog the app last published.
struct CheckAgentsIntent: AppIntent {
  static let title: LocalizedStringResource = "Check Agents"
  static let description = IntentDescription("Hear what your T3 Code agents are doing.")
  // The summary names threads, so it is not read out on a locked device.
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  func perform() async throws
    -> some IntentResult & ProvidesDialog & ReturnsValue<String> & ShowsSnippetView
  {
    if let live = try? await T3IntentDispatch.reply(to: ["action": "checkAgents"]),
      let message = live.message
    {
      let groups = live.agents ?? []
      return .result(
        value: message,
        dialog: IntentDialog(full: "\(message)", supporting: "\(live.summary ?? message)"),
        view: AgentsSnippet(groups: groups, note: groups.isEmpty ? message : live.unreachable)
      )
    }
    let catalog = T3IntentCatalog.load()
    let last = Self.summary(catalog.agents, updatedAt: catalog.updatedAt)
    let summary = "T3 Code couldn't reach your environments. Last known status: \(last)"
    return .result(value: summary, dialog: "\(summary)", view: AgentsSnippet(groups: [], note: summary))
  }

  static func summary(_ agents: T3IntentCatalog.Agents, updatedAt: String?) -> String {
    var parts: [String] = []
    if !agents.needYou.isEmpty {
      parts.append("\(agents.needYou.count) need you: \(agents.needYou.joined(separator: ", "))")
    }
    if agents.running > 0 { parts.append("\(agents.running) running") }
    if agents.failed > 0 { parts.append("\(agents.failed) failed") }
    var text = parts.isEmpty ? "No agents are running." : parts.joined(separator: ". ") + "."
    // The app republishes only on change, so this is when the status last changed while it ran.
    if let updatedAt, let date = ISO8601DateFormatter.t3.date(from: updatedAt),
      Date().timeIntervalSince(date) > 60
    {
      let day: Date.FormatStyle.DateStyle = Calendar.current.isDateInToday(date) ? .omitted : .abbreviated
      text += " As of \(date.formatted(date: day, time: .shortened))."
    }
    return text
  }
}

extension ISO8601DateFormatter {
  nonisolated(unsafe) static let t3: ISO8601DateFormatter = {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter
  }()
}
