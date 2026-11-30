import Foundation
import Network

/// Whether the phone has a connection to the internet, for LynxNetwork, which
/// LynxViewController sends in the `online` global prop. Lynx tells the app's
/// code nothing about the connection, and has no `navigator.onLine`, so the
/// shell watches it itself.
///
/// Online while NWPathMonitor's path is `satisfied`: there's a route out,
/// over Wi-Fi, cellular or a wired link. It needs no permission and shows the
/// user nothing.
final class NetworkStatus {
  private let monitor = NWPathMonitor()

  /// Online until the monitor's first path arrives, which comes just after
  /// it starts: the first global props go out before that, and an app
  /// shouldn't flash an offline screen at every launch.
  private(set) var online = true

  /// - Parameter onChange: called on the main queue each time `online`
  ///   changes, and only then: a new path with the same answer (another
  ///   Wi-Fi, or a switch to cellular) would only make the app run its
  ///   change detection for nothing.
  init(onChange: @escaping (Bool) -> Void) {
    monitor.pathUpdateHandler = { [weak self] path in
      let online = path.status == .satisfied
      guard let self, self.online != online else { return }
      self.online = online
      onChange(online)
    }
    // The main queue, where the controller's LynxView takes its updates and
    // `online` is read: no hop between threads, and nothing to lock.
    monitor.start(queue: .main)
  }

  /// The monitor runs until it's canceled, so it stops with its controller,
  /// which iOS can drop with its scene and build again.
  deinit {
    monitor.cancel()
  }
}
