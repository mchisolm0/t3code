import AppIntents

// The buttons of Home Screen widgets, compiled into the app and the widget extension. Keep every
// intent that Siri or Shortcuts can run out of this folder: while the app is not running, the
// system runs an intent both targets have in the extension, which has no JS runtime to answer.

struct WidgetSendMessageIntent: AppIntent {
  static let title: LocalizedStringResource = "Send Message to Agent"
  static let isDiscoverable = false
  static let openAppWhenRun = true
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  @Parameter(title: "Environment") var environmentId: String
  @Parameter(title: "Thread") var threadId: String
  @Parameter(title: "Message") var message: String

  init() {}

  init(environmentId: String, threadId: String, message: String) {
    self.environmentId = environmentId
    self.threadId = threadId
    self.message = message
  }

  func perform() async throws -> some IntentResult {
    _ = try await T3IntentDispatch.perform([
      "action": "sendMessage",
      "environmentId": environmentId,
      "threadId": threadId,
      "text": message,
    ])
    return .result()
  }
}

struct WidgetRunScheduledTaskIntent: AppIntent {
  static let title: LocalizedStringResource = "Run Scheduled Task"
  static let isDiscoverable = false
  static let openAppWhenRun = true
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  @Parameter(title: "Environment") var environmentId: String
  @Parameter(title: "Task") var taskId: String

  init() {}

  init(environmentId: String, taskId: String) {
    self.environmentId = environmentId
    self.taskId = taskId
  }

  func perform() async throws -> some IntentResult {
    _ = try await T3IntentDispatch.perform([
      "action": "runScheduledTask",
      "environmentId": environmentId,
      "taskId": taskId,
    ])
    return .result()
  }
}
