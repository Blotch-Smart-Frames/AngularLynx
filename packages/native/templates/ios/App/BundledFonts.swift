import CoreText
import Lynx
import UIKit

/// Registers the fonts of the app's `@font-face` rules with Lynx before the
/// first screen is laid out.
///
/// Lynx loads an `@font-face` font in the background, starting at the first
/// text that names it, and draws that text in a fallback meanwhile. With
/// layout off the UI thread, as this shell runs it, the text sometimes stayed
/// in the fallback. Lynx looks for a font registered under the family's name
/// before it falls back, so the text has its font from the first frame.
///
/// The build plugin puts the main bundle's fonts in the app as files, listed
/// in fonts.json (its bundled-fonts.ts). A font iOS can't read is left out,
/// and Lynx loads it from the bundle. So are all of them in the app `ng serve
/// --platform ios` runs, whose bundle comes from the dev server: an ejected
/// project still has the last `ng build`'s files, which can be older.
enum BundledFonts {
  private struct Font: Decodable {
    let family: String
    let file: String
  }

  static func register(from folder: URL) {
    let path = "angular-lynx-fonts"
    guard DevServer.shared.remoteURL(for: path) == nil else { return }
    let dir = folder.appendingPathComponent(path)
    // No list: the app has no fonts.
    guard let list = try? Data(contentsOf: dir.appendingPathComponent("fonts.json")),
      let fonts = try? JSONDecoder().decode([Font].self, from: list)
    else { return }
    for font in fonts {
      // Mapped rather than read, so launch only pays for the pages it uses.
      // Not registered with Core Text: Lynx registers the bundle's copy when a
      // text names it, and would report a second one as a duplicate.
      guard
        let data = try? Data(
          contentsOf: dir.appendingPathComponent(font.file), options: .mappedIfSafe),
        let descriptor = CTFontManagerCreateFontDescriptorFromData(data as CFData)
      else {
        NSLog("AngularLynx: couldn't read the bundled font \(font.family)")
        continue
      }
      // Lynx asks for the size each text needs.
      let uiFont = CTFontCreateWithFontDescriptor(descriptor, 16, nil) as UIFont
      LynxFontFaceManager.shared().register(uiFont, forName: font.family)
    }
  }
}
