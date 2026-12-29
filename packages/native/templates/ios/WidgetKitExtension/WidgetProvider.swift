import ImageIO
import SwiftUI
import WidgetKit

/// One of angular.json's `widgets`, for the bundle the generator writes. The
/// `kind` iOS knows the widget by is its `id`.
func appWidget(id: String, name: String, description: String, families: [WidgetFamily])
  -> some WidgetConfiguration
{
  StaticConfiguration(kind: id, provider: WidgetProvider(id: id)) { entry in
    WidgetView(name: name, entry: entry)
  }
  .configurationDisplayName(name)
  .description(description)
  .supportedFamilies(families)
  // The app gives the space around its content.
  .contentMarginsDisabled()
}

/// What iOS draws from `date` on.
struct WidgetEntry: TimelineEntry {
  /// What the app gave the widget, for its size.
  struct Filled {
    let version: WidgetVersion
    let block: WidgetBlock
    let images: WidgetImages
  }

  let date: Date
  /// Nil before the app fills the widget, or when what it was filled with
  /// can't be read.
  let filled: Filled?
}

/// Tells iOS what the widget shows, from what the app left in WidgetStore.
/// iOS asks when the person adds the widget, when the app says it changed, and
/// when the last version it was given asks for more. The app isn't running
/// then, or not in this process.
struct WidgetProvider: TimelineProvider {
  let id: String

  /// What iOS draws while it waits, or while a widget that isn't to be seen
  /// then is on a locked phone.
  func placeholder(in context: Context) -> WidgetEntry {
    WidgetEntry(date: Date(), filled: nil)
  }

  func getSnapshot(in context: Context, completion: @escaping (WidgetEntry) -> Void) {
    getTimeline(in: context) { completion($0.entries[0]) }
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<WidgetEntry>) -> Void) {
    let scale = context.environmentVariants.displayScale?.max() ?? 3
    let area = context.displaySize.width * context.displaySize.height
    completion(
      Self.timeline(
        id: id, store: WidgetStore(), size: Self.size(of: context.family),
        pixels: Double(area * scale * scale), now: Date()))
  }

  /// The widget's versions from `now` on, for a widget with so many `pixels`.
  static func timeline(id: String, store: WidgetStore?, size: String, pixels: Double, now: Date)
    -> Timeline<WidgetEntry>
  {
    let empty = [WidgetEntry(date: now, filled: nil)]
    let content: WidgetContent?
    do {
      content = try store?.read(id)
    } catch is WidgetContentError {
      // Another version of the app wrote it. The app writes it anew, and then
      // has the widget drawn again.
      return Timeline(entries: empty, policy: .never)
    } catch is DecodingError {
      return Timeline(entries: empty, policy: .never)
    } catch {
      // Not now, such as before the phone is first unlocked after it starts.
      return Timeline(entries: empty, policy: .after(now + retry))
    }
    guard let content, let store else { return Timeline(entries: empty, policy: .never) }

    var entries: [WidgetEntry] = []
    var drawn = 0.0
    for version in content.due(at: now) {
      let block = version.block(for: size)
      let images = WidgetImages(
        block, names: content.images, folder: store.folder(id), limit: pixels)
      drawn += images?.pixels ?? 0
      // iOS keeps every version it's given as it's drawn, images and all, and
      // draws none of them when that's too much. The rest wait until the
      // first of them is due.
      if !entries.isEmpty, drawn > pixels * mostWidgets {
        return Timeline(entries: entries, policy: .after(version.date))
      }
      entries.append(
        WidgetEntry(
          date: max(now, version.date),
          filled: images.map { WidgetEntry.Filled(version: version, block: block, images: $0) }))
    }
    return Timeline(entries: entries, policy: .never)
  }

  /// How soon to look again when the file couldn't be read.
  private static let retry: TimeInterval = 15 * 60
  /// How many widgets full of images iOS is given at once.
  private static let mostWidgets = 4.0

  static func size(of family: WidgetFamily) -> String {
    switch family {
    case .systemSmall: return "small"
    case .systemMedium: return "medium"
    default: return "large"
    }
  }
}

struct WidgetView: View {
  let name: String
  let entry: WidgetEntry

  @Environment(\.widgetFamily) private var family
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.showsWidgetContainerBackground) private var hasBackground

  var body: some View {
    content
      .widgetURL(entry.filled?.version.route.flatMap(WidgetLink.url))
      .modifier(WidgetBackground(color: background))
  }

  @ViewBuilder private var content: some View {
    if let filled = entry.filled {
      WidgetBlockView(
        block: filled.block, images: filled.images,
        // iOS opens a small widget's one link wherever it's tapped.
        hasLinks: family != .systemSmall
      )
      .padding(filled.version.padding)
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      .background(keptBackground)
    } else {
      WidgetPlaceholder(name: name)
    }
  }

  private var background: Color {
    if let color = entry.filled?.version.background {
      return Color(color, in: colorScheme)
    }
    return colorScheme == .dark ? Color(.sRGB, red: 0.11, green: 0.11, blue: 0.118) : .white
  }

  /// StandBy takes a widget's background away, for black. The app chose its
  /// text's colors for the background it gave, so that one stays.
  @ViewBuilder private var keptBackground: some View {
    if !hasBackground, entry.filled?.version.background != nil {
      WidgetKeptBackground(color: background)
    }
  }
}

/// On a Home Screen in one color, which has no backgrounds either, there's
/// nothing to keep: everything is drawn in that color.
private struct WidgetKeptBackground: View {
  let color: Color

  var body: some View {
    if #available(iOS 16.0, *) {
      InFullColor(color: color)
    }
  }

  @available(iOS 16.0, *)
  private struct InFullColor: View {
    let color: Color
    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
      if mode == .fullColor {
        ContainerRelativeShape().fill(color)
      }
    }
  }
}

private struct WidgetBackground: ViewModifier {
  let color: Color

  func body(content: Content) -> some View {
    if #available(iOS 17.0, *) {
      content.containerBackground(color, for: .widget)
    } else {
      content.background(color)
    }
  }
}

/// The app's icon and the widget's name: before the app fills it, when what it
/// was filled with can't be read, and while the phone is locked. iOS would
/// draw gray bars in place of a widget's text then, but the name says nothing
/// that the list of widgets doesn't.
struct WidgetPlaceholder: View {
  let name: String

  private static let side: CGFloat = 40

  var body: some View {
    VStack(spacing: 8) {
      if let icon {
        Image(decorative: icon, scale: 1)
          .resizable()
          .frame(width: Self.side, height: Self.side)
          .clipShape(RoundedRectangle(cornerRadius: Self.side * 0.225, style: .continuous))
      }
      Text(verbatim: name)
        .font(.subheadline)
        .multilineTextAlignment(.center)
        .lineLimit(2)
    }
    .padding(16)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .unredacted()
  }

  /// The icon, which the generator puts beside this file.
  private var icon: CGImage? {
    guard let file = Bundle.main.url(forResource: "AppIcon", withExtension: "png"),
      let source = CGImageSourceCreateWithURL(file as CFURL, nil)
    else { return nil }
    return CGImageSourceCreateThumbnailAtIndex(
      source, 0,
      [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceThumbnailMaxPixelSize: Self.side * 3,
      ] as CFDictionary)
  }
}
