import UIKit
import UniformTypeIdentifiers

/// The app's Share Extension: what iOS runs when the person picks the app in
/// another app's share sheet. The generator adds it to an app whose
/// angular.json has `shareTarget`, and its Info.plist's activation rule
/// lists the kinds of things `shareTarget.mimeTypes` names.
///
/// An extension is a process of its own, which iOS ends past about 120 MB,
/// so it can't run Lynx or the Angular app. It copies what's shared into
/// the App Group container it shares with the app, under
/// `AngularLynxShares/`, opens the app with the share scheme, and closes: the
/// app's ShareTargetModule hands the share to the runtime's
/// `LynxShareTarget`. Files are copied from the file iOS hands over, never
/// read into memory, so a long video doesn't come near the limit.
///
/// What it shows is minimal: a card saying it's sending to the app while it
/// copies, which most shares never see for long.
final class ShareViewController: UIViewController {
  /// The most bytes of files one share hands the app, all its files
  /// together: 20 MiB, as LynxFilePicker's FILE_PICKER_MAX_BYTES. The app
  /// reads them into memory as base64 to pass them to JavaScript, so a file
  /// that would take it past that is left out.
  private static let maxBytes = 20 * 1024 * 1024

  /// The types `shareTarget.mimeTypes` lists, from the extension's
  /// Info.plist: what's shared is checked against them, since the
  /// activation rule can only name broad kinds, such as "files".
  private let mimeTypes =
    Bundle.main.object(forInfoDictionaryKey: "AngularLynxShareMimeTypes") as? [String] ?? []

  /// The attachments are read on their own queues; their results are put
  /// together on this one.
  private let queue = DispatchQueue(label: "dev.angularlynx.share-extension")

  private var sharedTitle: String?
  private var texts: [String] = []
  /// The items (by index) whose attachments gave text, whose content text
  /// is then left out (see receive()).
  private var itemsWithText = Set<Int>()
  /// The item (by index) whose attachment gave the share's url: its content
  /// text is the page's title, as Safari gives it.
  private var urlItem: Int?
  private var url: String?
  private var files: [[String: String]] = []
  private var bytes = 0
  private var started = false
  private let spinner = UIActivityIndicatorView(style: .medium)
  private let label = UILabel()

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = UIColor.black.withAlphaComponent(0.2)
    let card = UIView()
    card.backgroundColor = .secondarySystemBackground
    card.layer.cornerRadius = 16
    card.translatesAutoresizingMaskIntoConstraints = false
    spinner.startAnimating()
    label.numberOfLines = 0
    let appName =
      Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? "the app"
    label.text = "Sending to \(appName)…"
    label.font = .preferredFont(forTextStyle: .body)
    label.adjustsFontForContentSizeCategory = true
    let stack = UIStackView(arrangedSubviews: [spinner, label])
    stack.axis = .horizontal
    stack.spacing = 12
    stack.translatesAutoresizingMaskIntoConstraints = false
    card.addSubview(stack)
    view.addSubview(card)
    NSLayoutConstraint.activate([
      card.centerXAnchor.constraint(equalTo: view.centerXAnchor),
      card.centerYAnchor.constraint(equalTo: view.centerYAnchor),
      card.widthAnchor.constraint(lessThanOrEqualTo: view.widthAnchor, constant: -32),
      stack.topAnchor.constraint(equalTo: card.topAnchor, constant: 20),
      stack.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -20),
      stack.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 24),
      stack.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -24),
    ])
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    guard !started else { return }
    started = true
    receive()
  }

  // MARK: Reading the share

  private func receive() {
    guard let folder = Self.sharesFolder() else {
      // Without the App Group there's nowhere the app can read: the
      // entitlement is missing, as when the app was signed without it.
      finish(opening: false)
      return
    }
    let id = "\(Self.sortableNow())-\(UUID().uuidString)"
    // Written under a hidden name, then renamed once complete, so the app
    // never takes a share that's half written.
    let pending = folder.appendingPathComponent(".\(id)", isDirectory: true)
    do {
      try FileManager.default.createDirectory(at: pending, withIntermediateDirectories: true)
    } catch {
      finish(opening: false)
      return
    }

    let items = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
    let group = DispatchGroup()
    for (index, item) in items.enumerated() {
      if sharedTitle == nil, let title = item.attributedTitle?.string, !title.isEmpty {
        sharedTitle = title
      }
      for provider in item.attachments ?? [] {
        read(provider, of: index, into: pending, group: group)
      }
    }
    group.notify(queue: queue) {
      // A share sheet that hands over text only as the item's content: the
      // page's title beside the link of the item that gave the url, as
      // Safari's, or else a selection's text, when the item's attachments
      // gave the app none.
      for (index, item) in items.enumerated() {
        guard let content = item.attributedContentText?.string, !content.isEmpty else { continue }
        if index == self.urlItem {
          if self.sharedTitle == nil { self.sharedTitle = content }
        } else if !self.itemsWithText.contains(index), self.accepts("text/plain") {
          self.texts.append(content)
        }
      }
      let complete = self.write(pending, as: folder.appendingPathComponent(id, isDirectory: true))
      DispatchQueue.main.async { self.finish(opening: complete) }
    }
  }

  /// Reads one attachment, as the first of these the app takes: a link
  /// (`text/uri-list`), text (`text/plain`), the link as text for an app
  /// that takes text but not links (as Android shares a link), or a file of
  /// an accepted type. An attachment often offers several of them, such as
  /// a page's link and its text, so one the app doesn't take falls through
  /// to the next rather than ending the attachment.
  private func read(
    _ provider: NSItemProvider, of itemIndex: Int, into folder: URL, group: DispatchGroup
  ) {
    /// Called on the queue.
    let addText = { (text: String) in
      self.texts.append(text)
      self.itemsWithText.insert(itemIndex)
    }
    let isFileURL = provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier)
    let isLink = !isFileURL && provider.hasItemConformingToTypeIdentifier(UTType.url.identifier)
    let isText = !isFileURL && provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier)

    if isLink, accepts("text/uri-list") {
      readLink(provider, group: group) { link in
        // The first link is the share's url, as the Web Share API's
        // ShareData has one; any more go with the text.
        if self.url == nil {
          self.url = link
          self.urlItem = itemIndex
        } else {
          addText(link)
        }
      }
      return
    }
    if isText, accepts("text/plain") {
      group.enter()
      provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) { item, _ in
        let text = (item as? String) ?? (item as? Data).flatMap { String(data: $0, encoding: .utf8) }
        self.queue.async {
          if let text, !text.isEmpty { addText(text) }
          group.leave()
        }
      }
      return
    }
    if isLink, accepts("text/plain") {
      readLink(provider, group: group) { link in addText(link) }
      return
    }

    // A file, in the first of its types that's content (not a link to it)
    // and accepted. A provider lists its types from the richest down, such
    // as public.heic before public.jpeg, which is the one to keep.
    let identifier = provider.registeredTypeIdentifiers.first { identifier in
      guard let type = UTType(identifier), type.conforms(to: .data), !type.conforms(to: .url)
      else { return false }
      return accepts(type.preferredMIMEType ?? "application/octet-stream")
    }
    if let identifier {
      let type = UTType(identifier)
      group.enter()
      _ = provider.loadFileRepresentation(forTypeIdentifier: identifier) { file, _ in
        // The file iOS hands over is deleted once this returns, so it's
        // copied before then.
        let copied = file.flatMap {
          self.copy($0, named: Self.fileName($0, suggested: provider.suggestedName, type: type),
            type: type, into: folder)
        }
        self.queue.async {
          if let copied { self.files.append(copied) }
          group.leave()
        }
      }
      return
    }

    // A file offered only as a link to it, as some file providers share:
    // its type comes from its extension.
    if isFileURL {
      group.enter()
      provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier) { item, _ in
        var copied: [String: String]?
        if let file = (item as? URL) ?? (item as? Data).flatMap({ URL(dataRepresentation: $0, relativeTo: nil) }),
          file.isFileURL
        {
          let type = UTType(filenameExtension: file.pathExtension)
          if self.accepts(type?.preferredMIMEType ?? "application/octet-stream") {
            let scoped = file.startAccessingSecurityScopedResource()
            copied = self.copy(file, named: file.lastPathComponent, type: type, into: folder)
            if scoped { file.stopAccessingSecurityScopedResource() }
          }
        }
        self.queue.async {
          if let copied { self.files.append(copied) }
          group.leave()
        }
      }
    }
  }

  /// Loads an attachment's web link and hands it to `use` on the queue.
  private func readLink(
    _ provider: NSItemProvider, group: DispatchGroup, _ use: @escaping (String) -> Void
  ) {
    group.enter()
    provider.loadItem(forTypeIdentifier: UTType.url.identifier) { item, _ in
      let link = (item as? URL) ?? (item as? Data).flatMap { URL(dataRepresentation: $0, relativeTo: nil) }
      self.queue.async {
        if let link, !link.isFileURL { use(link.absoluteString) }
        group.leave()
      }
    }
  }

  /// Copies `file` into the share, if it fits in what's left of the limit,
  /// and returns its entry for share.json.
  private func copy(_ file: URL, named name: String, type: UTType?, into folder: URL)
    -> [String: String]?
  {
    let size = (try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
    let path = "\(UUID().uuidString)-\(name)"
    // Reserved under the queue, so two files can't both take the last of
    // the limit.
    let fits = queue.sync { () -> Bool in
      guard bytes + size <= Self.maxBytes else { return false }
      bytes += size
      return true
    }
    guard fits else { return nil }
    guard (try? FileManager.default.copyItem(at: file, to: folder.appendingPathComponent(path))) != nil
    else {
      queue.sync { bytes -= size }
      return nil
    }
    return [
      "path": path,
      "name": name,
      "type": type?.preferredMIMEType ?? "application/octet-stream",
    ]
  }

  /// The name the app sees: the one the sharing app suggests, with the
  /// type's extension when it has none, or the file's own.
  private static func fileName(_ file: URL, suggested: String?, type: UTType?) -> String {
    guard let suggested, !suggested.isEmpty else { return file.lastPathComponent }
    if (suggested as NSString).pathExtension.isEmpty, let ext = type?.preferredFilenameExtension {
      return "\(suggested).\(ext)"
    }
    return suggested
  }

  /// Writes the share's share.json and moves the share where the app looks.
  /// Returns false, leaving nothing behind, when there's nothing to hand
  /// over: nothing shared was of a type the app takes.
  private func write(_ pending: URL, as final: URL) -> Bool {
    var manifest: [String: Any] = ["files": files]
    if let sharedTitle { manifest["title"] = sharedTitle }
    if !texts.isEmpty { manifest["text"] = texts.joined(separator: "\n") }
    if let url { manifest["url"] = url }
    guard files.count > 0 || !texts.isEmpty || url != nil,
      let data = try? JSONSerialization.data(withJSONObject: manifest),
      (try? data.write(to: pending.appendingPathComponent("share.json"))) != nil,
      (try? FileManager.default.moveItem(at: pending, to: final)) != nil
    else {
      try? FileManager.default.removeItem(at: pending)
      return false
    }
    return true
  }

  // MARK: Handing it to the app

  /// Opens the app, which takes the share, and closes the extension. If
  /// the app doesn't open, the card says to open it, since the share waits
  /// for it.
  private func finish(opening: Bool) {
    guard opening, let scheme = Bundle.main.object(forInfoDictionaryKey: "AngularLynxShareScheme") as? String,
      let url = URL(string: "\(scheme)://share")
    else {
      extensionContext?.completeRequest(returningItems: nil)
      return
    }
    openApp(url) { opened in
      DispatchQueue.main.async {
        guard !opened else {
          self.extensionContext?.completeRequest(returningItems: nil)
          return
        }
        let appName =
          Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? "the app"
        self.label.text = "Saved. Open \(appName) to see it."
        self.spinner.stopAnimating()
        self.spinner.isHidden = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
          self.extensionContext?.completeRequest(returningItems: nil)
        }
      }
    }
  }

  /// A Share Extension has no API to open its app: `extensionContext.open`
  /// works only in widgets, and `UIApplication.shared` isn't available to an
  /// extension. The UIApplication is in the view controller's responder
  /// chain, though, and its `open(_:options:completionHandler:)` opens the
  /// app as a link would, so it's called through the Objective-C runtime,
  /// as share extensions of apps on the App Store do. Apple doesn't support
  /// it, so it's only a shortcut: the share waits in the App Group either
  /// way, and the app takes it the next time it comes to the front.
  /// `done` hears whether the app opened.
  private func openApp(_ url: URL, done: @escaping (Bool) -> Void) {
    let selector = NSSelectorFromString("openURL:options:completionHandler:")
    var responder: UIResponder? = self
    while let current = responder {
      if current is UIApplication, current.responds(to: selector),
        let implementation = current.method(for: selector)
      {
        typealias Open = @convention(c) (
          AnyObject, Selector, NSURL, NSDictionary, (@convention(block) (Bool) -> Void)?
        ) -> Void
        let open = unsafeBitCast(implementation, to: Open.self)
        open(current, selector, url as NSURL, NSDictionary(), { opened in done(opened) })
        return
      }
      responder = current.next
    }
    done(false)
  }

  // MARK: Helpers

  /// Whether `shareTarget.mimeTypes` takes `mime`: the type itself, its
  /// `type/*`, or `*/*`.
  private func accepts(_ mime: String) -> Bool {
    let mime = mime.lowercased()
    let major = mime.split(separator: "/").first.map(String.init) ?? ""
    return mimeTypes.contains { accepted in
      accepted == "*/*" || accepted == mime || accepted == "\(major)/*"
    }
  }

  /// The App Group container's share folder (see ShareTargetModule).
  private static func sharesFolder() -> URL? {
    guard let group = Bundle.main.object(forInfoDictionaryKey: "AngularLynxShareGroup") as? String,
      let container = FileManager.default.containerURL(
        forSecurityApplicationGroupIdentifier: group)
    else { return nil }
    return container.appendingPathComponent("AngularLynxShares", isDirectory: true)
  }

  /// Milliseconds since 1970, zero-padded, so the folders sort oldest first.
  private static func sortableNow() -> String {
    String(format: "%015.0f", Date().timeIntervalSince1970 * 1000)
  }
}
