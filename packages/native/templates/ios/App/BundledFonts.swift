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
///
/// load() does the same for a font the app adds with `lynx.addFont()`, which
/// Lynx loads just as late.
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
        register(data, as: font.family)
      else {
        NSLog("AngularLynx: couldn't read the bundled font \(font.family)")
        continue
      }
    }
  }

  /// Loads the font `lynx.addFont()` has just added for `family`, registers it
  /// under that name, and then calls `done` with nil, or with why it couldn't.
  ///
  /// Lynx starts loading the font at the first text that names it, and draws
  /// that text in the font registered under the name meanwhile: the packaged
  /// `@font-face` font of the same name, if there is one. The text stayed in it
  /// (issue #1699). With the added font registered, it's right from the start.
  ///
  /// It registers whatever the family, as text in a font only `addFont()` has
  /// is drawn in the system font until Lynx has loaded it.
  static func load(_ family: String, src: String, done: @escaping (String?) -> Void) {
    // Each url() of the CSS `src`, read as Lynx reads it: up to the first `)`,
    // without quotes. A local() font is on the phone already.
    let quotes = CharacterSet(charactersIn: "\"'").union(.whitespaces)
    let urls = src.components(separatedBy: "url(").dropFirst().compactMap {
      $0.components(separatedBy: ")").first?.trimmingCharacters(in: quotes)
    }
    guard !urls.isEmpty else {
      done(nil)
      return
    }
    load(family, urls: urls[...], done: done)
  }

  // The first that loads, as for a `src` in CSS.
  private static func load(
    _ family: String, urls: ArraySlice<String>, done: @escaping (String?) -> Void
  ) {
    guard let url = urls.first else {
      done("Couldn't load the font added as \(family)")
      return
    }
    data(from: url) { data in
      if let data, register(data, as: family) {
        done(nil)
      } else {
        load(family, urls: urls.dropFirst(), done: done)
      }
    }
  }

  private static func data(from url: String, done: @escaping (Data?) -> Void) {
    if url.hasPrefix("data:") {
      done(url.range(of: ";base64,").flatMap { Data(base64Encoded: String(url[$0.upperBound...])) })
    } else {
      BundleResourceFetcher.shared.load(url) { data, _ in done(data) }
    }
  }

  // False for data that isn't a font iOS can read.
  private static func register(_ data: Data, as family: String) -> Bool {
    guard let descriptor = CTFontManagerCreateFontDescriptorFromData(data as CFData) else {
      return false
    }
    // Lynx asks for the size each text needs.
    let uiFont = CTFontCreateWithFontDescriptor(descriptor, 16, nil) as UIFont
    LynxFontFaceManager.shared().register(uiFont, forName: family)
    return true
  }
}
