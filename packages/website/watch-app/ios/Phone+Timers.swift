import WatchConnectivity

struct KitchenTimer: Codable {
  let dish: String
  let minutes: Int
}

extension Phone {
  /// Gets what the phone app gave send(). watchOS forgets it once this
  /// returns, so save it here.
  @objc func session(_ session: WCSession, didReceiveUserInfo message: [String: Any]) {
    guard let id = message["id"] as? String,
      let json = message["json"] as? Data,
      (try? JSONDecoder().decode(KitchenTimer.self, from: json)) != nil
    else { return }
    // Under its id, so a message that comes twice is still one timer.
    var timers = UserDefaults.standard.dictionary(forKey: "timers") ?? [:]
    timers[id] = json
    UserDefaults.standard.set(timers, forKey: "timers")
  }
}
