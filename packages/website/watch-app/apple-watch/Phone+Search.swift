import WatchConnectivity

extension Phone {
  /// Asks the phone app, whose onRequest() answers. Calls `found` with nil when
  /// there's no answer, such as when the app isn't open on the phone.
  func search(_ text: String, found: @escaping ([Recipe]?) -> Void) {
    guard let json = try? JSONEncoder().encode(["search": text]) else { return found(nil) }
    WCSession.default.sendMessage(
      ["json": json],
      replyHandler: { answer in
        // Without `json`, `error` says why: not-open, no-answer or failed.
        let recipes = (answer["json"] as? Data).flatMap {
          try? JSONDecoder().decode([Recipe].self, from: $0)
        }
        DispatchQueue.main.async { found(recipes) }
      },
      errorHandler: { _ in DispatchQueue.main.async { found(nil) } })
  }
}
