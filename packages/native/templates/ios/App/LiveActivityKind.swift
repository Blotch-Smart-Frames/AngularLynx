import ActivityKit
import Foundation

/// One of angular.json's `liveActivities`. The generator writes a type for each
/// (AngularLynxLiveActivities.swift), such as `DeliveryAttributes`, which an
/// app's own Swift names in `ActivityConfiguration(for:)`.
///
/// The app and the extension that draws are both built from this file.
@available(iOS 16.2, *)
protocol LiveActivityKind: ActivityAttributes where ContentState == LiveActivityState<Values> {
  associatedtype Values: Codable & Hashable

  static var kind: String { get }
  /// The page a tap opens.
  var route: String? { get }

  init(route: String?)
}

@available(iOS 16.2, *)
extension LiveActivityKind {
  /// For `widgetURL`, which has a tap open the app at the route. Without a
  /// route it's nil, and a tap opens the app where it was.
  var link: URL? { route.flatMap(WidgetLink.url) }
}
