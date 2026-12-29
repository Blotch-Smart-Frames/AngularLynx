import ActivityKit
import SwiftUI
import WidgetKit

/// How a kind looks when the app draws none itself: the icon, the title and
/// the text, what's left of the time or a short text, and a progress bar. The
/// person's text size, light and dark mode and the colors of the Lock Screen
/// are iOS's own.
@available(iOS 16.2, *)
struct PlainLiveActivity<Kind: LiveActivityKind>: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: Kind.self) { context in
      VStack(spacing: 12) {
        HStack(spacing: 12) {
          AppIconImage(side: 40)
          LiveActivityWords(state: context.state)
          Spacer(minLength: 0)
          LiveActivityFigure(state: context.state)
            .font(.title2.weight(.semibold))
        }
        LiveActivityBar(state: context.state)
      }
      .padding(16)
      .widgetURL(context.attributes.link)
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) { AppIconImage(side: 40) }
        DynamicIslandExpandedRegion(.trailing) {
          LiveActivityFigure(state: context.state)
            .font(.title3.weight(.semibold))
            .frame(maxHeight: .infinity)
        }
        DynamicIslandExpandedRegion(.center) {
          LiveActivityWords(state: context.state)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        DynamicIslandExpandedRegion(.bottom) { LiveActivityBar(state: context.state) }
      } compactLeading: {
        AppIconImage(side: 22)
      } compactTrailing: {
        LiveActivityFigure(state: context.state)
      } minimal: {
        AppIconImage(side: 22)
      }
      .widgetURL(context.attributes.link)
    }
  }
}

@available(iOS 16.2, *)
private struct LiveActivityWords<Values: Codable & Hashable>: View {
  let state: LiveActivityState<Values>

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(verbatim: state.title).font(.headline).lineLimit(1)
      if let text = state.text {
        Text(verbatim: text).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
      }
    }
  }
}

/// The one thing there's room for beside the icon.
@available(iOS 16.2, *)
private struct LiveActivityFigure<Values: Codable & Hashable>: View {
  let state: LiveActivityState<Values>

  var body: some View {
    if let text = state.shortText {
      Text(verbatim: text).lineLimit(1)
    } else if let countdown = state.countdown {
      // SwiftUI gives a timer all the width there is, for the longest text it
      // may come to. A hidden one of the length it has now keeps it small.
      Text(verbatim: countdown.widest)
        .monospacedDigit()
        .hidden()
        .overlay(alignment: .trailing) {
          Text(timerInterval: countdown, countsDown: true)
            .monospacedDigit()
            .multilineTextAlignment(.trailing)
        }
    } else if let progress = state.progress {
      Text(progress, format: .percent.precision(.fractionLength(0)))
    }
  }
}

@available(iOS 16.2, *)
private struct LiveActivityBar<Values: Codable & Hashable>: View {
  let state: LiveActivityState<Values>

  var body: some View {
    if let progress = state.progress {
      ProgressView(value: min(max(progress, 0), 1))
    }
  }
}

extension ClosedRange where Bound == Date {
  /// The widest text a timer shows on its way from here to zero.
  fileprivate var widest: String {
    let seconds = upperBound.timeIntervalSince(lowerBound)
    if seconds >= 36_000 { return "00:00:00" }
    if seconds >= 3_600 { return "0:00:00" }
    return seconds >= 600 ? "00:00" : "0:00"
  }
}
