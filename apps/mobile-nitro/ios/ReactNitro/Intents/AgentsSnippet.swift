import SwiftUI

/// The card Siri and Shortcuts show with Check Agents, since they drop line breaks from its text.
struct AgentsSnippet: View {
  // Siri cuts off a tall card.
  private static let maxRows = 6

  let rows: [T3IntentDispatch.AgentRow]

  var body: some View {
    if !rows.isEmpty {
      VStack(alignment: .leading, spacing: 12) {
        ForEach(Array(rows.prefix(Self.maxRows).enumerated()), id: \.offset) { _, row in
          HStack(alignment: .firstTextBaseline, spacing: 10) {
            row.status.icon.font(.subheadline)
            VStack(alignment: .leading, spacing: 2) {
              Text(verbatim: row.title).font(.subheadline.weight(.semibold)).lineLimit(1)
              if let detail = row.detail {
                Text(verbatim: detail).font(.footnote).foregroundStyle(.secondary).lineLimit(2)
              }
            }
          }
          .accessibilityElement(children: .combine)
        }
        if rows.count > Self.maxRows {
          Text(verbatim: "+\(rows.count - Self.maxRows)").font(.footnote).foregroundStyle(.secondary)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding()
    }
  }
}

extension T3IntentDispatch.AgentRow.Status {
  @ViewBuilder fileprivate var icon: some View {
    switch self {
    case .needsYou:
      Image(systemName: "exclamationmark.bubble.fill").foregroundStyle(.orange)
        .accessibilityLabel("Needs you")
    case .running:
      Image(systemName: "circle.dashed").foregroundStyle(.blue).accessibilityLabel("Running")
    case .failed:
      Image(systemName: "xmark.circle.fill").foregroundStyle(.red).accessibilityLabel("Failed")
    }
  }
}
