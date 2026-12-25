import SwiftUI

/// The card Siri and Shortcuts show for Check Agents. Siri shows it in place of the dialog's text, so
/// anything the user must see is in here.
struct AgentsSnippet: View {
  // Siri cuts off a tall card.
  private static let maxRows = 6

  let rows: [T3IntentDispatch.AgentRow]
  let note: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      ForEach(Array(rows.prefix(Self.maxRows).enumerated()), id: \.offset) { _, row in
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          row.status.icon.font(.subheadline).frame(width: 22)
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
          .accessibilityLabel("\(rows.count - Self.maxRows) more")
      }
      if let note {
        Text(verbatim: note).font(rows.isEmpty ? .subheadline : .footnote)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding()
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
