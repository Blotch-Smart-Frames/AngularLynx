import SwiftUI
import WidgetKit

/// Draws what the app gave a widget: a column, a row, or what's in one. The
/// runtime worked out whether each fills its parent, so Android's shell, whose
/// layouts have other rules than SwiftUI's stacks, draws the same.
struct WidgetBlockView: View {
  let block: WidgetBlock
  let images: WidgetImages
  /// Whether a tap can open a column's or row's own route.
  let hasLinks: Bool

  /// How much larger the person's text size makes text.
  @ScaledMetric(relativeTo: .body) private var textScale: CGFloat = 1
  @Environment(\.colorScheme) private var colorScheme

  /// A progress bar's width where it has no parent to fill, as Android's.
  private static let barWidth: CGFloat = 100
  private static let barHeight: CGFloat = 6

  var body: some View {
    switch block.kind {
    case .box(let box):
      if hasLinks, let url = box.route.flatMap(WidgetLink.url) {
        Link(destination: url) {
          filling(stack(box), alignment(of: box)).contentShape(Rectangle())
        }
      } else {
        filling(stack(box), alignment(of: box))
      }
    case .text(let words):
      filling(text(words), Alignment(horizontal: horizontal(words.align), vertical: .top))
    case .image(let picture):
      image(picture)
    case .progress(let progress):
      filling(bar(progress), .topLeading)
    }
  }

  private func filling(_ content: some View, _ alignment: Alignment) -> some View {
    content.frame(
      maxWidth: block.fillWidth ? .infinity : nil,
      maxHeight: block.fillHeight ? .infinity : nil,
      alignment: alignment)
  }

  @ViewBuilder private func stack(_ box: WidgetBlock.Box) -> some View {
    let spacing = box.justify == .between ? 0 : box.spacing
    Group {
      if box.isRow {
        HStack(alignment: vertical(box.align), spacing: spacing) { children(of: box) }
      } else {
        VStack(alignment: horizontal(box.align), spacing: spacing) { children(of: box) }
      }
    }
    .padding(box.padding)
  }

  private func children(of box: WidgetBlock.Box) -> some View {
    ForEach(box.children.indices, id: \.self) { index in
      let child = box.children[index]
      if index > 0, box.justify == .between {
        Spacer(minLength: box.spacing)
      }
      WidgetBlockView(block: child, images: images, hasLinks: hasLinks)
        // First come those only as large as their content, and the others
        // share what's left.
        .layoutPriority((box.isRow ? child.fillWidth : child.fillHeight) ? 0 : 1)
    }
  }

  private func text(_ words: WidgetBlock.Words) -> some View {
    let weights: [WidgetBlock.Weight: Font.Weight] = [.medium: .medium, .bold: .bold]
    let alignments: [WidgetBlock.Place: TextAlignment] = [.center: .center, .end: .trailing]
    return Text(verbatim: words.text)
      .font(.system(size: words.fontSize * textScale, weight: weights[words.fontWeight] ?? .regular))
      .foregroundColor(words.color.map(color) ?? .primary)
      .multilineTextAlignment(alignments[words.align] ?? .leading)
      .lineLimit(words.maxLines)
  }

  /// Covers its place, and is cropped to it.
  @ViewBuilder private func image(_ picture: WidgetBlock.Picture) -> some View {
    let box = Color.clear
      .overlay(drawn(picture))
      .frame(width: picture.size?.width, height: picture.size?.height)
      .clipped()
      .accessibilityElement(children: .ignore)
    if let label = picture.label {
      box.accessibilityLabel(Text(verbatim: label)).accessibilityAddTraits(.isImage)
    } else {
      box.accessibilityHidden(true)
    }
  }

  @ViewBuilder private func drawn(_ picture: WidgetBlock.Picture) -> some View {
    if let file = images.image(picture.index) {
      let image = Image(decorative: file, scale: 1)
      if let tint = picture.tint {
        image.renderingMode(.template).resizable().scaledToFill().foregroundColor(color(tint))
      } else {
        image.resizable().inOneColor().scaledToFill()
      }
    }
  }

  private func bar(_ progress: WidgetBlock.Progress) -> some View {
    let color = progress.color.map(color) ?? .blue
    return Capsule()
      .fill(color.opacity(0.2))
      .overlay(
        GeometryReader { space in
          Capsule().fill(color).frame(width: space.size.width * progress.value)
        }
      )
      .clipShape(Capsule())
      .frame(width: block.fillWidth ? nil : Self.barWidth, height: Self.barHeight)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(Text(verbatim: progress.label ?? ""))
      .accessibilityValue(
        Text(progress.value, format: .percent.precision(.fractionLength(0))))
  }

  private func color(_ color: WidgetColor) -> Color { Color(color, in: colorScheme) }

  private func horizontal(_ place: WidgetBlock.Place) -> HorizontalAlignment {
    switch place {
    case .start: return .leading
    case .center: return .center
    case .end: return .trailing
    }
  }

  private func vertical(_ place: WidgetBlock.Place) -> VerticalAlignment {
    switch place {
    case .start: return .top
    case .center: return .center
    case .end: return .bottom
    }
  }

  /// Where the children are in the space the column or row has over.
  private func alignment(of box: WidgetBlock.Box) -> Alignment {
    // The spacers take what's over with `between`.
    let along = WidgetBlock.Place(rawValue: box.justify.rawValue) ?? .start
    return box.isRow
      ? Alignment(horizontal: horizontal(along), vertical: vertical(box.align))
      : Alignment(horizontal: horizontal(box.align), vertical: vertical(along))
  }
}

extension Color {
  init(_ color: WidgetColor, in scheme: ColorScheme) {
    let part = scheme == .dark ? color.dark : color.light
    self.init(
      .sRGB, red: part.red, green: part.green, blue: part.blue, opacity: part.opacity)
  }
}

extension Image {
  /// Keeps the image's light and dark on a Home Screen the person has in one
  /// color, where an image is otherwise a blank square of it.
  @ViewBuilder fileprivate func inOneColor() -> some View {
    if #available(iOS 18.0, macOS 15.0, *) {
      widgetAccentedRenderingMode(.desaturated)
    } else {
      self
    }
  }
}
