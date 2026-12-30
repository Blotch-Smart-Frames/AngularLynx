import SwiftUI
import WidgetKit

/// The app's own look for its kind `delivery`.
@available(iOS 16.2, *)
struct DeliveryActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: DeliveryAttributes.self) { context in
      VStack(alignment: .leading, spacing: 8) {
        Text(context.state.title).font(.headline)
        Text("\(context.state.values.driver), \(context.state.values.stops) stops away")
        if let progress = context.state.progress {
          ProgressView(value: progress)
        }
      }
      .padding(16)
      .widgetURL(context.attributes.link)
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.center) { Text(context.state.title) }
      } compactLeading: {
        Image(systemName: "bicycle")
      } compactTrailing: {
        Text(context.state.shortText ?? "\(context.state.values.stops)")
      } minimal: {
        Image(systemName: "bicycle")
      }
      .widgetURL(context.attributes.link)
    }
  }
}
