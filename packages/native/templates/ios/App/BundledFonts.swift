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
/// Lynx loads just as late, and has it win over an `@font-face` font of the
/// same name.
enum BundledFonts {
  private struct Font: Decodable {
    let family: String
    let file: String
  }

  // The packaged fonts by family, for reset() to put back. Like `view`, used
  // on the main thread.
  private static var packaged: [String: UIFont] = [:]

  // The families load() has registered a font for. The main thread changes it,
  // and Lynx's engine thread reads it for each text it lays out.
  private static var added: Set<String> = []
  private static let lock = NSLock()

  /// Whether text in `family` is drawn in a font load() registered.
  static func hasAdded(_ family: String) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return added.contains(family)
  }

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
    lock.lock()
    let families = added
    added.removeAll()
    lock.unlock()
    for family in families {
      register(packaged[family], installed: nil, as: family)
    }
    return view
  }

  // Has Lynx draw text in `family` in `font`, or else in the installed font or
  // family named `installed`. Nil takes away what was registered before, which
  // Lynx's header doesn't let Swift pass.
  private static func register(_ font: UIFont?, installed: String?, as family: String) {
    let manager = LynxFontFaceManager.shared()
    manager.perform(NSSelectorFromString("registerFont:forName:"), with: font, with: family)
    manager.perform(
      NSSelectorFromString("registerFamilyName:withAliasName:"), with: installed, with: family)
  }

  /// Loads the font `lynx.addFont()` has just added for `family`, registers it
  /// under that name, and then calls `done` with nil, or with why it couldn't.
  /// `forView` is what reset() returned for the caller's LynxView.
  ///
  /// Without this, text stayed in another font (issue #1699), for two reasons:
  ///
  /// - Lynx starts loading the font at the first text that names it, and draws
  ///   that text in the font registered under the name meanwhile, or in the
  ///   system font. With the added font registered, it's right from the start.
  /// - Lynx sets the app's `@font-face` rules again when a later text
  ///   with a `font-family` is styled, over the rule `lynx.addFont()` set under
  ///   one of their names. So for a family in `added`, it gets no rule at all
  ///   (see LynxFontFaceContext below), and uses the registered font.
  static func load(
    _ family: String, src: String, forView: Int, done: @escaping (String?) -> Void
  ) {
    _ = rulesSwapped
    load(family, sources: sources(in: src)[...], forView: forView, done: done)
  }

  // Swaps in LynxFontFaceContext's replacement below. A static's initializer
  // runs once: swapping twice would put Lynx's own method back.
  private static let rulesSwapped: Void = {
    guard
      let original = class_getInstanceMethod(
        LynxFontFaceContext.self,
        #selector(LynxFontFaceContext.getFontFace(withFamilyName:))),
      let replacement = class_getInstanceMethod(
        LynxFontFaceContext.self,
        #selector(LynxFontFaceContext.angularLynx_getFontFace(withFamilyName:)))
    else { return }
    method_exchangeImplementations(original, replacement)
  }()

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
      // By name, so Lynx picks the family's font for each text's weight.
      if UIFont(name: name, size: 16) != nil || !UIFont.fontNames(forFamilyName: name).isEmpty {
        add(nil, installed: name, as: family, forView: forView, done: done)
      } else {
        load(family, sources: sources.dropFirst(), forView: forView, done: done)
      }
    case .url(let url):
      data(from: url) { data in
        guard let font = data.flatMap(uiFont(from:)) else {
          load(family, sources: sources.dropFirst(), forView: forView, done: done)
          return
        }
        add(font, installed: nil, as: family, forView: forView, done: done)
      }
    }
  }

  private static func add(
    _ font: UIFont?, installed: String?, as family: String, forView: Int,
    done: @escaping (String?) -> Void
  ) {
    DispatchQueue.main.async {
      if forView == view {
        register(font, installed: installed, as: family)
        lock.lock()
        added.insert(family)
        lock.unlock()
      }
      done(nil)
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

extension LynxFontFaceContext {
  /// Swapped with `getFontFaceWithFamilyName:`, which Lynx asks for a family's
  /// rule as it lays a text out. The rule's font comes before a registered one,
  /// so a family with an added font has none (see BundledFonts.load()).
  @objc fileprivate func angularLynx_getFontFace(withFamilyName name: String?) -> LynxFontFace? {
    if let name, BundledFonts.hasAdded(name) { return nil }
    // Lynx's own, since the two are swapped.
    return angularLynx_getFontFace(withFamilyName: name)
  }
}
