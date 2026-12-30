import Foundation

/// The route of a widget or a Live Activity as the link WidgetKit gives the
/// app for a tap, which is the only thing either can give it. The scheme isn't
/// one of the app's (Info.plist doesn't list it, and the build refuses it in
/// angular.json's `deepLinkSchemes`), so it stays WidgetKit's own.
/// SceneDelegate takes the route out for the router: LynxLinking never sees an
/// address the app didn't declare.
///
/// The app and the extension that draws are both built from this file, which
/// only an app with `widgets` or `liveActivities` has.
enum WidgetLink {
  static let scheme = "angularlynx-widget"

  /// The longest route, in UTF-16 units, as the runtime counts them.
  private static let mostCharacters = 500

  static func url(route: String) -> URL? {
    var link = URLComponents()
    link.scheme = scheme
    // Encodes a query's `?` and a fragment's `#` with the rest.
    link.path = route
    return link.url
  }

  static func isOne(_ url: URL) -> Bool { url.scheme?.lowercased() == scheme }

  static func route(of url: URL) -> String? {
    guard isOne(url), let link = URLComponents(url: url, resolvingAgainstBaseURL: false),
      link.host == nil, isRoute(link.path)
    else { return nil }
    return link.path
  }

  /// A path in the app, and nothing that names another place: two slashes
  /// first would start another site's address.
  static func isRoute(_ route: String) -> Bool {
    route.utf16.count <= mostCharacters
      && route.range(of: "^/(?![/\\\\])[^\\p{Cc}]*\\z", options: .regularExpression) != nil
  }
}
