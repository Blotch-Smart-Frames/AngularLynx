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

  // The packaged fonts by family, for reset() to put back. Like `added` and
  // `view`, used on the main thread.
  private static var packaged: [String: UIFont] = [:]

  // The families load() has registered a font for.
  private static var added: Set<String> = []

  // Counts the LynxViews, so a font that loads after its view has gone isn't
  // given to the next one, whose app hasn't added it.
  private static var view = 0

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
        let loaded = uiFont(from: data)
      else {
        NSLog("AngularLynx: couldn't read the bundled font \(font.family)")
        continue
      }
      packaged[font.family] = loaded
      LynxFontFaceManager.shared().register(loaded, forName: font.family)
    }
  }

  /// Puts the packaged fonts back, for a new LynxView: Lynx keeps registered
  /// fonts for the process, iOS can disconnect the scene and build a new
  /// controller in it, and the app starting there hasn't added any font yet.
  /// Returns the view's number, for load().
  static func reset() -> Int {
    view += 1
    for family in added {
      if let font = packaged[family] {
        LynxFontFaceManager.shared().register(font, forName: family)
      } else {
        // Lynx takes a font away when it's given nil for the name, which its
        // header doesn't let Swift pass.
        LynxFontFaceManager.shared().perform(
          NSSelectorFromString("registerFont:forName:"), with: nil, with: family)
      }
    }
    added.removeAll()
    return view
  }

  /// Loads the font `lynx.addFont()` has just added for `family`, registers it
  /// under that name, and then calls `done` with nil, or with why it couldn't.
  /// `forView` is what reset() returned for the caller's LynxView.
  ///
  /// Lynx starts loading the font at the first text that names it. Meanwhile
  /// it draws that text in the font registered under the name, which is the
  /// packaged `@font-face` font of the same name, or in the system font if
  /// there's none. The text stayed in it (issue #1699). With the added font
  /// registered, it's right from the start.
  static func load(
    _ family: String, src: String, forView: Int, done: @escaping (String?) -> Void
  ) {
    load(family, sources: sources(in: src)[...], forView: forView, done: done)
  }

  private enum Source {
    case url(String)
    case local(String)
  }

  // The entries of a CSS `src`, read as Lynx reads them: up to the first `)`,
  // without quotes.
  private static func sources(in src: String) -> [Source] {
    let quotes = CharacterSet(charactersIn: "\"'").union(.whitespaces)
    let entry = try! NSRegularExpression(pattern: "(url|local)\\(([^)]*)\\)")
    let text = src as NSString
    return entry.matches(in: src, range: NSRange(location: 0, length: text.length)).map {
      let value = text.substring(with: $0.range(at: 2)).trimmingCharacters(in: quotes)
      return text.substring(with: $0.range(at: 1)) == "url" ? .url(value) : .local(value)
    }
  }

  // The first that loads, as for a `src` in CSS.
  private static func load(
    _ family: String, sources: ArraySlice<Source>, forView: Int,
    done: @escaping (String?) -> Void
  ) {
    switch sources.first {
    case .none:
      done("No url() or local() in the src of the font added as \(family) could be loaded")
    case .local(let name):
      // Lynx draws text in an installed font without loading anything, so it
      // needs none registered.
      if UIFont(name: name, size: 16) != nil || !UIFont.fontNames(forFamilyName: name).isEmpty {
        done(nil)
      } else {
        load(family, sources: sources.dropFirst(), forView: forView, done: done)
      }
    case .url(let url):
      data(from: url) { data in
        guard let font = data.flatMap(uiFont(from:)) else {
          load(family, sources: sources.dropFirst(), forView: forView, done: done)
          return
        }
        DispatchQueue.main.async {
          if forView == view {
            LynxFontFaceManager.shared().register(font, forName: family)
            added.insert(family)
          }
          done(nil)
        }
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

  // Nil for data that isn't a font iOS can read.
  private static func uiFont(from data: Data) -> UIFont? {
    CTFontManagerCreateFontDescriptorFromData(data as CFData).map {
      // Lynx asks for the size each text needs.
      CTFontCreateWithFontDescriptor($0, 16, nil) as UIFont
    }
  }
}
