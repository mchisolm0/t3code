import AppIntents

struct T3AppShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: SendMessageIntent(),
      phrases: [
        "Message my agent in \(.applicationName)",
        "Send \(\.$thread) a message in \(.applicationName)",
      ],
      shortTitle: "Message Agent",
      systemImageName: "paperplane"
    )
    AppShortcut(
      intent: NewChatIntent(),
      phrases: [
        "Start a chat in \(.applicationName)",
        "Start a chat in \(\.$project) with \(.applicationName)",
      ],
      shortTitle: "Start Chat",
      systemImageName: "square.and.pencil"
    )
    AppShortcut(
      intent: CheckAgentsIntent(),
      phrases: [
        // Siri hands wordings not listed here to built-in apps such as Wallet or to a web search.
        "What are my agents doing in \(.applicationName)",
        "How are my agents doing in \(.applicationName)",
        "What are my agents working on in \(.applicationName)",
        "Check my agents in \(.applicationName)",
        "Check on my agents in \(.applicationName)",
        "Check agents in \(.applicationName)",
        "Agent status in \(.applicationName)",
      ],
      shortTitle: "Check Agents",
      systemImageName: "circle.dashed"
    )
    AppShortcut(
      intent: ReadReplyIntent(),
      phrases: [
        "What did my agent say in \(.applicationName)",
        "What did \(\.$thread) say in \(.applicationName)",
        "Read \(\.$thread) in \(.applicationName)",
      ],
      shortTitle: "Read Reply",
      systemImageName: "text.bubble"
    )
    AppShortcut(
      intent: RunScheduledTaskIntent(),
      phrases: ["Run \(\.$task) in \(.applicationName)"],
      shortTitle: "Run Task",
      systemImageName: "clock"
    )
  }
}
