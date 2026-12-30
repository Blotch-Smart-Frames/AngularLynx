import ImageIO
import SwiftUI

/// The app's icon, `side` points wide, with the corners iOS gives it. An
/// extension can't draw the app's own from its asset catalog, so the generator
/// puts the file beside this one.
struct AppIconImage: View {
  let side: CGFloat

  var body: some View {
    if let icon {
      Image(decorative: icon, scale: 1)
        .resizable()
        .frame(width: side, height: side)
        .clipShape(RoundedRectangle(cornerRadius: side * 0.225, style: .continuous))
    }
  }

  private var icon: CGImage? {
    guard let file = Bundle.main.url(forResource: "AppIcon", withExtension: "png"),
      let source = CGImageSourceCreateWithURL(file as CFURL, nil)
    else { return nil }
    return CGImageSourceCreateThumbnailAtIndex(
      source, 0,
      [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceThumbnailMaxPixelSize: side * 3,
      ] as CFDictionary)
  }
}
