import Foundation

/// Saved content that isn't what this version of the app writes.
struct WidgetContentError: Error {
  /// What's wrong, without the content itself.
  let what: String
}

/// A color for light mode and one for dark mode.
struct WidgetColor: Decodable, Equatable {
  struct Components: Equatable {
    let red: Double
    let green: Double
    let blue: Double
    let opacity: Double
  }

  let light: Components
  let dark: Components

  private enum Key: String, CodingKey { case light, dark }

  init(from decoder: Decoder) throws {
    let fields = try decoder.container(keyedBy: Key.self)
    light = try Self.components(fields.decode(String.self, forKey: .light))
    dark = try Self.components(fields.decode(String.self, forKey: .dark))
  }

  /// `#RRGGBBAA`.
  private static func components(_ hex: String) throws -> Components {
    guard hex.range(of: "^#[0-9A-F]{8}\\z", options: .regularExpression) != nil,
      let value = UInt32(hex.dropFirst(), radix: 16)
    else { throw WidgetContentError(what: "a color") }
    let part = { (shift: UInt32) in Double((value >> shift) & 0xff) / 255 }
    return Components(red: part(24), green: part(16), blue: part(8), opacity: part(0))
  }
}

/// What a widget is made of. Its layout is worked out in the runtime
/// (widget-view.ts).
struct WidgetBlock: Decodable, Equatable {
  enum Place: String, Decodable { case start, center, end }
  enum Justify: String, Decodable { case start, center, end, between }
  enum Weight: String, Decodable { case normal, medium, bold }

  /// A column or a row.
  struct Box: Equatable {
    let isRow: Bool
    let spacing: Double
    let padding: Double
    let align: Place
    let justify: Justify
    let route: String?
    let children: [WidgetBlock]
  }

  struct Words: Equatable {
    let text: String
    let fontSize: Double
    let fontWeight: Weight
    let align: Place
    let maxLines: Int?
    let color: WidgetColor?
  }

  struct Picture: Equatable {
    /// Which of the content's images it is.
    let index: Int
    /// In points, or nil for one that fills its parent.
    let size: CGSize?
    let tint: WidgetColor?
    let label: String?
  }

  struct Progress: Equatable {
    let value: Double
    let color: WidgetColor?
    let label: String?
  }

  enum Kind: Equatable {
    case box(Box)
    case text(Words)
    case image(Picture)
    case progress(Progress)
  }

  /// Whether it's as large as its parent allows, or only as its content.
  let fillWidth: Bool
  let fillHeight: Bool
  let kind: Kind

  private enum Key: String, CodingKey {
    case type, fillWidth, fillHeight, spacing, padding, align, justify, route, children
    case text, fontSize, fontWeight, maxLines, color, image, width, height, tint, label, value
  }

  init(from decoder: Decoder) throws {
    let fields = try decoder.container(keyedBy: Key.self)
    let number = { (key: Key, range: ClosedRange<Double>) throws -> Double in
      let value = try fields.decode(Double.self, forKey: key)
      guard range.contains(value) else { throw WidgetContentError(what: key.rawValue) }
      return value
    }
    let words = { (key: Key) throws -> String in
      let text = try fields.decode(String.self, forKey: key)
      guard text.utf16.count <= WidgetContent.mostCharacters else {
        throw WidgetContentError(what: key.rawValue)
      }
      return text
    }
    let color = { (key: Key) in try fields.decodeIfPresent(WidgetColor.self, forKey: key) }
    let label = { try fields.contains(.label) ? words(.label) : nil }

    fillWidth = try fields.decode(Bool.self, forKey: .fillWidth)
    fillHeight = try fields.decode(Bool.self, forKey: .fillHeight)
    switch try fields.decode(String.self, forKey: .type) {
    case let type where type == "column" || type == "row":
      let route = try fields.decodeIfPresent(String.self, forKey: .route)
      kind = .box(
        Box(
          isRow: type == "row",
          spacing: try number(.spacing, 0...100),
          padding: try number(.padding, 0...100),
          align: try fields.decode(Place.self, forKey: .align),
          justify: try fields.decode(Justify.self, forKey: .justify),
          route: try route.map(WidgetLink.checked),
          children: try fields.decode([WidgetBlock].self, forKey: .children)))
    case "text":
      let hasMost = fields.contains(.maxLines)
      kind = .text(
        Words(
          text: try words(.text),
          fontSize: try number(.fontSize, 1...200),
          fontWeight: try fields.decode(Weight.self, forKey: .fontWeight),
          align: try fields.decode(Place.self, forKey: .align),
          maxLines: hasMost ? Int(try number(.maxLines, 1...100)) : nil,
          color: try color(.color)))
    case "image":
      let hasSize = fields.contains(.width)
      guard hasSize || (fillWidth && fillHeight) else {
        throw WidgetContentError(what: "an image without a size")
      }
      kind = .image(
        Picture(
          index: try fields.decode(Int.self, forKey: .image),
          size: hasSize
            ? CGSize(width: try number(.width, 1...500), height: try number(.height, 1...500))
            : nil,
          tint: try color(.tint),
          label: try label()))
    case "progress":
      kind = .progress(
        Progress(value: try number(.value, 0...1), color: try color(.color), label: try label()))
    default:
      throw WidgetContentError(what: "a block's type")
    }
  }

  /// The block and those in it, each with how deep it is, from 1.
  func all(depth: Int = 1) -> [(block: WidgetBlock, depth: Int)] {
    guard case .box(let box) = kind else { return [(self, depth)] }
    return [(self, depth)] + box.children.flatMap { $0.all(depth: depth + 1) }
  }

  /// Its images, one for each time one is drawn.
  var pictures: [Picture] {
    all().compactMap {
      guard case .image(let picture) = $0.block.kind else { return nil }
      return picture
    }
  }
}

/// One version of what a widget shows, from `date` on.
struct WidgetVersion: Decodable, Equatable {
  let date: Date
  let background: WidgetColor?
  let padding: Double
  let route: String?
  let content: WidgetBlock
  let sizes: [String: WidgetBlock]

  private enum Key: String, CodingKey { case at, background, padding, route, content, sizes }

  init(from decoder: Decoder) throws {
    let fields = try decoder.container(keyedBy: Key.self)
    date = Date(timeIntervalSince1970: try fields.decode(Double.self, forKey: .at) / 1000)
    background = try fields.decodeIfPresent(WidgetColor.self, forKey: .background)
    padding = try fields.decode(Double.self, forKey: .padding)
    route = try fields.decodeIfPresent(String.self, forKey: .route).map(WidgetLink.checked)
    content = try fields.decode(WidgetBlock.self, forKey: .content)
    sizes = try fields.decode([String: WidgetBlock].self, forKey: .sizes)
    guard (0...100).contains(padding) else { throw WidgetContentError(what: "padding") }
    guard Set(sizes.keys).isSubset(of: ["small", "medium", "large"]) else {
      throw WidgetContentError(what: "a size")
    }
  }

  func block(for size: String) -> WidgetBlock { sizes[size] ?? content }
}

/// What the app last gave a widget (`LynxWidgets.show`), as it's saved.
///
/// The runtime has checked it already, with errors that name the mistake. It's
/// checked again here each time it's read: the widget extension reads it in a
/// process of its own, with little memory, and the file may be from another
/// version of the app. Everything is checked before anything is drawn.
struct WidgetContent {
  static let mostCharacters = 500

  /// The format `data` writes. A file with another isn't read.
  private static let version = 1
  private static let mostBlocks = 50
  private static let mostDepth = 4
  private static let mostImages = 8
  private static let mostVersions = 25

  /// The images' files, beside the content's.
  let images: [String]
  let versions: [WidgetVersion]

  private struct File: Decodable {
    struct View: Decodable { let entries: [WidgetVersion] }
    let images: [String]
    let view: View
  }

  private struct Format: Decodable { let version: Int }

  /// The file for a view the runtime sent, which is JSON, and its images'
  /// files. The same view with the same images makes the same file.
  static func data(view: String, images: [String]) -> Data {
    let names = images.map { "\"\($0)\"" }.joined(separator: ",")
    return Data("{\"version\":\(version),\"images\":[\(names)],\"view\":\(view)}".utf8)
  }

  /// Throws for anything `data` doesn't write.
  init(_ data: Data) throws {
    let decoder = JSONDecoder()
    guard try decoder.decode(Format.self, from: data).version == Self.version else {
      throw WidgetContentError(what: "another version")
    }
    let file = try decoder.decode(File.self, from: data)
    images = file.images
    versions = file.view.entries
    guard images.allSatisfy(Self.isImage) else {
      throw WidgetContentError(what: "an image's name")
    }
    guard (1...Self.mostVersions).contains(versions.count) else {
      throw WidgetContentError(what: "the number of versions")
    }
    for block in versions.flatMap({ [$0.content] + $0.sizes.values }) {
      let blocks = block.all()
      let pictures = block.pictures
      guard blocks.count <= Self.mostBlocks, blocks.allSatisfy({ $0.depth <= Self.mostDepth }),
        pictures.count <= Self.mostImages, pictures.allSatisfy({ images.indices.contains($0.index) })
      else { throw WidgetContentError(what: "the number of blocks or images") }
    }
  }

  private static func isImage(_ name: String) -> Bool {
    name.range(of: "^[0-9a-f]{64}\\.(png|jpg)\\z", options: .regularExpression) != nil
  }

  /// The version due at `now`, and those after it.
  func due(at now: Date) -> ArraySlice<WidgetVersion> {
    versions[(versions.lastIndex { $0.date <= now } ?? 0)...]
  }
}

/// The route of a widget as the link WidgetKit gives the app for a tap, which
/// is the only thing a widget can give it. The scheme isn't one of the app's
/// (Info.plist doesn't list it, and the build refuses it in angular.json's
/// `deepLinkSchemes`), so it stays the widget's own. SceneDelegate takes the
/// route out for the router: LynxLinking never sees an address the app didn't
/// declare.
enum WidgetLink {
  static let scheme = "angularlynx-widget"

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
      link.host == nil
    else { return nil }
    return try? checked(link.path)
  }

  /// A path in the app, and nothing that names another place: two slashes
  /// first would start another site's address.
  static func checked(_ route: String) throws -> String {
    guard route.utf16.count <= WidgetContent.mostCharacters,
      route.range(of: "^/(?![/\\\\])[^\\p{Cc}]*\\z", options: .regularExpression) != nil
    else { throw WidgetContentError(what: "a route") }
    return route
  }
}
