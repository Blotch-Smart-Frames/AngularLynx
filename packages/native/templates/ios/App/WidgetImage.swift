import Foundation
import ImageIO
import UniformTypeIdentifiers

/// The app's images as its widgets keep them.
enum WidgetImage {
  /// Pixels in a point on the sharpest iPhones. The widget extension makes an
  /// image smaller for the others.
  private static let density = 3.0
  /// The most pixels an image may have, as on Android. A small file may ask for
  /// far more memory than the phone has.
  private static let mostPixels = 100_000_000
  private static let quality = 0.9

  /// The image for a box of `boxWidth` by `boxHeight` points: upright, no
  /// larger than it needs to be, and without the original's metadata, such as
  /// where it was taken. Nil when it isn't an image iOS can read.
  static func file(_ data: Data, boxWidth: Double, boxHeight: Double) -> WidgetStore.Image? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
      let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
      let width = properties[kCGImagePropertyPixelWidth] as? Int,
      let height = properties[kCGImagePropertyPixelHeight] as? Int,
      width > 0, height > 0, width <= mostPixels / height
    else { return nil }
    // As the photo is held: one stored on its side has the two swapped.
    let isOnItsSide = (properties[kCGImagePropertyOrientation] as? Int ?? 1) >= 5
    let (across, down) = isOnItsSide ? (height, width) : (width, height)
    let scale = scaleToCover(
      width: across, height: down, boxWidth: boxWidth * density, boxHeight: boxHeight * density)
    guard
      let image = CGImageSourceCreateThumbnailAtIndex(
        source, 0,
        [
          kCGImageSourceCreateThumbnailFromImageAlways: true,
          kCGImageSourceCreateThumbnailWithTransform: true,
          kCGImageSourceThumbnailMaxPixelSize: max(
            1, (Double(max(width, height)) * scale).rounded(.up)),
        ] as CFDictionary)
    else { return nil }
    return encoded(image)
  }

  /// How much to scale an image for a box: enough to cover it, and never larger
  /// than the image is. One much longer than the box, such as a panorama, is
  /// kept to twice the box's pixels, so no image takes more memory than the
  /// widget has for it.
  static func scaleToCover(width: Int, height: Int, boxWidth: Double, boxHeight: Double) -> Double {
    let cover = max(boxWidth / Double(width), boxHeight / Double(height))
    let most = (2 * boxWidth * boxHeight / (Double(width) * Double(height))).squareRoot()
    return min(1, cover, most)
  }

  /// Drawn again with 8 bits a color, which a widget's memory is counted in: a
  /// PNG may have 16.
  private static func encoded(_ image: CGImage) -> WidgetStore.Image? {
    let isOpaque = [.none, .noneSkipFirst, .noneSkipLast].contains(image.alphaInfo)
    let alpha: CGImageAlphaInfo = isOpaque ? .noneSkipLast : .premultipliedLast
    guard let sRGB = CGColorSpace(name: CGColorSpace.sRGB),
      let context = CGContext(
        data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0,
        space: sRGB, bitmapInfo: alpha.rawValue)
    else { return nil }
    context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    let data = NSMutableData()
    let type = isOpaque ? UTType.jpeg : UTType.png
    guard let drawn = context.makeImage(),
      let file = CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil)
    else { return nil }
    CGImageDestinationAddImage(
      file, drawn, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
    guard CGImageDestinationFinalize(file) else { return nil }
    return WidgetStore.Image(data as Data, isPNG: !isOpaque)
  }
}
