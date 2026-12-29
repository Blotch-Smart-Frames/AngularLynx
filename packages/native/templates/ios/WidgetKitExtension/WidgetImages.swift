import Foundation
import ImageIO

/// The images of one version of a widget in one size, which are read only as
/// they're drawn. The extension has little memory, and iOS ends one that takes
/// too much, so together they have no more pixels than `limit`: the app saved
/// them no larger than they're drawn, but on a widget larger than this one.
struct WidgetImages {
  private let files: [URL]
  private let scale: Double
  /// How many pixels drawing them takes.
  let pixels: Double

  /// Nil when an image the block draws can't be read.
  init?(_ block: WidgetBlock, names: [String], folder: URL, limit: Double) {
    files = names.map(folder.appendingPathComponent)
    var total = 0.0
    for picture in block.pictures {
      guard let size = Self.size(files[picture.index]) else { return nil }
      total += Double(size.width) * Double(size.height)
    }
    scale = Self.scale(pixels: total, limit: limit)
    pixels = min(total, limit)
  }

  /// How much smaller to make images of so many pixels.
  static func scale(pixels: Double, limit: Double) -> Double {
    pixels > limit ? (limit / pixels).squareRoot() : 1
  }

  func image(_ index: Int) -> CGImage? {
    guard let source = CGImageSourceCreateWithURL(files[index] as CFURL, nil),
      let size = Self.size(source)
    else { return nil }
    // A thumbnail is decoded at the smaller size, never whole.
    let longest = max(1, (Double(max(size.width, size.height)) * scale).rounded())
    return CGImageSourceCreateThumbnailAtIndex(
      source, 0,
      [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceThumbnailMaxPixelSize: longest,
      ] as CFDictionary)
  }

  private static func size(_ file: URL) -> (width: Int, height: Int)? {
    CGImageSourceCreateWithURL(file as CFURL, nil).flatMap(size)
  }

  private static func size(_ source: CGImageSource) -> (width: Int, height: Int)? {
    guard
      let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
      let width = properties[kCGImagePropertyPixelWidth] as? Int,
      let height = properties[kCGImagePropertyPixelHeight] as? Int, width > 0, height > 0
    else { return nil }
    return (width, height)
  }
}
