import SwiftUI

/// The card Siri and Shortcuts show for Check Agents. Siri shows it in place of the dialog's text, so
/// anything the user must see is in here.
struct AgentsSnippet: View {
  // Siri cuts off a tall card.
  private static let maxRows = 3

  let groups: [T3IntentDispatch.AgentGroup]
  let note: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      ForEach(groups, id: \.status) { group in
        VStack(alignment: .leading, spacing: 8) {
          Label {
            Text(verbatim: group.heading)
          } icon: {
            Image(systemName: group.status.symbol)
          }
          .font(.footnote.weight(.semibold))
          .foregroundStyle(group.status.color)
          .accessibilityAddTraits(.isHeader)
          ForEach(Array(group.rows.prefix(Self.maxRows).enumerated()), id: \.offset) { _, row in
            VStack(alignment: .leading, spacing: 2) {
              Text(verbatim: row.title).font(.subheadline.weight(.semibold))
              if let detail = row.detail {
                Text(verbatim: detail).font(.footnote).foregroundStyle(.secondary)
              }
            }
            .accessibilityElement(children: .combine)
          }
          if group.rows.count > Self.maxRows {
            Text(verbatim: "+\(group.rows.count - Self.maxRows)")
              .font(.footnote).foregroundStyle(.secondary)
              .accessibilityLabel("\(group.rows.count - Self.maxRows) more")
          }
        }
      }
      if let note {
        Text(verbatim: note).font(groups.isEmpty ? .subheadline : .footnote)
      }
    }
    .fixedSize(horizontal: false, vertical: true)
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding()
  }
}

extension T3IntentDispatch.AgentGroup.Status {
  fileprivate var symbol: String {
    switch self {
    case .needsYou: "exclamationmark.bubble.fill"
    case .running: "circle.dashed"
    case .failed: "xmark.circle.fill"
    }
  }

  fileprivate var color: Color {
    switch self {
    case .needsYou: .orange
    case .running: .blue
    case .failed: .red
    }
  }
}
