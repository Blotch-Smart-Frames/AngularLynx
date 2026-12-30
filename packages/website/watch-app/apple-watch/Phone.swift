import Foundation
import WatchConnectivity

struct Recipe: Codable {
  let name: String
}

/// The phone app, which talks to this one with LynxWatchApp.
final class Phone: NSObject, ObservableObject, WCSessionDelegate {
  @Published private(set) var recipe: Recipe?

  override init() {
    super.init()
    WCSession.default.delegate = self
    WCSession.default.activate()
  }

  /// Reaches the app's onMessage(), also when the phone is out of reach now.
  func done(_ recipe: Recipe) {
    guard let json = try? JSONEncoder().encode(recipe) else { return }
    // It starts with the time in milliseconds, which puts messages in order.
    let id = "\(Int(Date().timeIntervalSince1970 * 1000))-\(UUID().uuidString)"
    WCSession.default.transferUserInfo(["id": id, "json": json])
  }

  func session(
    _ session: WCSession, activationDidCompleteWith state: WCSessionActivationState,
    error: Error?
  ) {
    // What the phone set while this app was closed.
    show(session.receivedApplicationContext)
  }

  func session(_ session: WCSession, didReceiveApplicationContext context: [String: Any]) {
    show(context)
  }

  /// Shows what the phone gave setState(), and ignores what isn't a recipe: a
  /// newer version of the phone app may send something else.
  private func show(_ context: [String: Any]) {
    guard let json = context["json"] as? Data,
      let recipe = try? JSONDecoder().decode(Recipe.self, from: json)
    else { return }
    DispatchQueue.main.async { self.recipe = recipe }
  }
}
