import UIKit

/// An image from another app, such as a photo or a song's artwork, as the
/// modules that read them send it to Angular: a JPEG no larger than the app
/// asked for, in base64.
enum ScaledJpeg {
  /// `{ base64, width, height }` for `image`, whose longest side is `side` at
  /// most, in pixels, or nil for one that can't be drawn. The frameworks may
  /// give a larger image than they were asked for.
  ///
  /// Drawn again in sRGB, it reads the same in a browser or on a display that
  /// ignores the iPhone's wider colors.
  static func answer(for image: UIImage, side: CGFloat, quality: CGFloat) -> [String: Any]? {
    let pixels = CGSize(
      width: image.size.width * image.scale, height: image.size.height * image.scale)
    let longest = max(pixels.width, pixels.height)
    guard longest > 0 else { return nil }
    let scale = min(1, side / longest)
    let size = CGSize(
      width: max(1, (pixels.width * scale).rounded()),
      height: max(1, (pixels.height * scale).rounded()))
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    format.opaque = true
    format.preferredRange = .standard
    let data = UIGraphicsImageRenderer(size: size, format: format).jpegData(
      withCompressionQuality: quality
    ) { context in
      // A JPEG has no transparency: a cut-out would be on black.
      UIColor.white.setFill()
      context.fill(CGRect(origin: .zero, size: size))
      image.draw(in: CGRect(origin: .zero, size: size))
    }
    guard !data.isEmpty else { return nil }
    return [
      "base64": data.base64EncodedString(), "width": Int(size.width), "height": Int(size.height),
    ]
  }
}
