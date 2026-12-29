import CryptoKit
import Foundation

/// What the app gave its widgets, in a folder for each one: `content.json`,
/// and the images beside it.
///
/// The app writes it and the widget extension reads it, in processes of their
/// own that may run at the same time, so it's in their App Group. Each file is
/// written whole under another name and then takes the place of the last one,
/// the content after the images it names.
struct WidgetStore {
  /// An image's file, named after what's in it, so the same one is saved once.
  struct Image {
    let name: String
    let data: Data

    init(_ data: Data, isPNG: Bool) {
      let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
      self.data = data
      name = digest + (isPNG ? ".png" : ".jpg")
    }
  }

  let root: URL

  init(root: URL) {
    self.root = root
  }

  /// The one in the App Group Info.plist names (`AngularLynxWidgetGroup`,
  /// which the generator writes with the entitlement), or nil when the app
  /// isn't signed for it.
  init?() {
    guard
      let group = Bundle.main.object(forInfoDictionaryKey: "AngularLynxWidgetGroup") as? String,
      let container = FileManager.default.containerURL(
        forSecurityApplicationGroupIdentifier: group)
    else { return nil }
    self.init(root: container.appendingPathComponent("AngularLynxWidgets", isDirectory: true))
  }

  func folder(_ id: String) -> URL { root.appendingPathComponent(id, isDirectory: true) }

  private func file(_ id: String) -> URL { folder(id).appendingPathComponent("content.json") }

  /// What the widget shows, or nil when the app hasn't filled it. Throws a
  /// WidgetContentError or a DecodingError for a file this version doesn't
  /// know, and another error when the file can't be read now, such as before
  /// the phone is first unlocked.
  func read(_ id: String) throws -> WidgetContent? {
    guard FileManager.default.fileExists(atPath: file(id).path) else { return nil }
    return try WidgetContent(Data(contentsOf: file(id)))
  }

  /// Saves `view`, which is JSON, with its `images`, in the order it numbers
  /// them. Returns whether that changed anything.
  func write(_ id: String, view: String, images: [Image]) throws -> Bool {
    let content = WidgetContent.data(view: view, images: images.map(\.name))
    // Not saved when it couldn't be read again.
    let names = Set(try WidgetContent(content).images)
    let before = try? Data(contentsOf: file(id))
    let folder = folder(id)
    let manager = FileManager.default
    let isWhole = images.allSatisfy {
      manager.fileExists(atPath: folder.appendingPathComponent($0.name).path)
    }
    if before == content, isWhole { return false }

    try makeRoot()
    try manager.createDirectory(at: folder, withIntermediateDirectories: true)
    // Not only while the phone is unlocked: a refresh in the background may
    // write while it's locked, and iOS draws the widgets then too.
    let options: Data.WritingOptions = [
      .atomic, .completeFileProtectionUntilFirstUserAuthentication,
    ]
    for image in images {
      let file = folder.appendingPathComponent(image.name)
      // Its name is its bytes' own.
      if !manager.fileExists(atPath: file.path) {
        try image.data.write(to: file, options: options)
      }
    }
    try content.write(to: file(id), options: options)

    // The extension may be drawing what was there before, so its images stay
    // until the next change.
    let kept = before.flatMap { try? WidgetContent($0).images } ?? []
    for name in try manager.contentsOfDirectory(atPath: folder.path)
    where name != "content.json" && !names.contains(name) && !kept.contains(name) {
      try? manager.removeItem(at: folder.appendingPathComponent(name))
    }
    return true
  }

  /// Deletes what the widget shows. Returns whether there was anything.
  func clear(_ id: String) throws -> Bool {
    guard FileManager.default.fileExists(atPath: folder(id).path) else { return false }
    try FileManager.default.removeItem(at: folder(id))
    return true
  }

  /// The folder, which no backup has: the app fills the widgets again, and
  /// what they show may be private.
  private func makeRoot() throws {
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    var folder = root
    try folder.setResourceValues(values)
  }
}
