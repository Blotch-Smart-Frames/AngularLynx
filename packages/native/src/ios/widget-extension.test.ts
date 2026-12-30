import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEMPLATES_DIR } from '../generate.ts';

/**
 * CI's unit tests run on Linux, which has no swiftc. Its iOS build compiles
 * these files, and a Mac runs them here.
 */
const hasSwift = (() => {
  if (process.platform !== 'darwin') return false;
  try {
    execFileSync('xcrun', ['--find', 'swiftc'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

/** The Swift the widget extension is built from, and what saves its images. */
const SOURCES = [
  'App/WidgetLink.swift',
  'App/WidgetContent.swift',
  'App/WidgetStore.swift',
  'App/WidgetImage.swift',
  'WidgetKitExtension/WidgetImages.swift',
  'WidgetKitExtension/WidgetDrawing.swift',
  'WidgetKitExtension/AppIconImage.swift',
  'WidgetKitExtension/WidgetProvider.swift',
].map((file) => path.join(TEMPLATES_DIR, 'ios', file));

/**
 * Runs each case and prints what came of it, as one JSON object by the cases'
 * names. What's drawn is read as the color of a few of its pixels.
 */
const MAIN = String.raw`
import ImageIO
import SwiftUI
import UniformTypeIdentifiers
import WidgetKit

let root = URL(fileURLWithPath: CommandLine.arguments[1])
var results: [String: Any] = [:]

// MARK: What the runtime sends

func column(_ children: String, _ more: String = "") -> String { box("column", children, more) }
func row(_ children: String, _ more: String = "") -> String { box("row", children, more) }
func box(_ type: String, _ children: String, _ more: String) -> String {
  var fields = [
    "type": "\"\(type)\"", "fillWidth": "true", "fillHeight": "true", "spacing": "0",
    "padding": "0", "align": "\"start\"", "justify": "\"start\"",
  ]
  for (name, value) in object(more) { fields[name] = value }
  let text = fields.map { "\"\($0.key)\":\($0.value)" }.joined(separator: ",")
  return "{\(text),\"children\":[\(children)]}"
}
/// The fields of "a=1 b=2".
func object(_ text: String) -> [(String, String)] {
  text.split(separator: " ").map {
    let parts = $0.split(separator: "=", maxSplits: 1)
    return (String(parts[0]), String(parts[1]))
  }
}
func image(_ index: Int, _ side: Int? = nil, _ more: String = "") -> String {
  let size = side.map { ",\"width\":\($0),\"height\":\($0)" } ?? ""
  return "{\"type\":\"image\",\"fillWidth\":\(side == nil),\"fillHeight\":\(side == nil),\"image\":\(index)\(size)\(more)}"
}
func text(_ text: String, _ more: String = "") -> String {
  "{\"type\":\"text\",\"fillWidth\":true,\"fillHeight\":false,\"text\":\"\(text)\",\"fontSize\":14,\"fontWeight\":\"bold\",\"align\":\"start\"\(more)}"
}
func progress(_ value: Double, fills: Bool = true) -> String {
  "{\"type\":\"progress\",\"fillWidth\":\(fills),\"fillHeight\":false,\"value\":\(value),\"color\":{\"light\":\"#FF0000FF\",\"dark\":\"#0000FFFF\"}}"
}
func entry(_ content: String, at: Int = 0, padding: Int = 0, _ more: String = "") -> String {
  "{\"at\":\(at),\"padding\":\(padding),\"sizes\":{},\"content\":\(content)\(more)}"
}
func view(_ entries: String...) -> String { "{\"entries\":[\(entries.joined(separator: ","))]}" }

// MARK: Images

func picture(_ width: Int, _ height: Int, _ colors: [CGColor], alpha: Bool = false) -> CGImage {
  let context = CGContext(
    data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
    space: CGColorSpace(name: CGColorSpace.sRGB)!,
    bitmapInfo: (alpha ? CGImageAlphaInfo.premultipliedLast : .noneSkipLast).rawValue)!
  let part = width / colors.count
  for (index, color) in colors.enumerated() {
    context.setFillColor(color)
    context.fill(CGRect(x: index * part, y: 0, width: part, height: height))
  }
  return context.makeImage()!
}
func file(_ image: CGImage, _ type: UTType, _ properties: [CFString: Any] = [:]) -> Data {
  let data = NSMutableData()
  let file = CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil)!
  CGImageDestinationAddImage(file, image, properties as CFDictionary)
  CGImageDestinationFinalize(file)
  return data as Data
}
let red = CGColor(srgbRed: 1, green: 0, blue: 0, alpha: 1)
let green = CGColor(srgbRed: 0, green: 1, blue: 0, alpha: 1)
let blue = CGColor(srgbRed: 0, green: 0, blue: 1, alpha: 1)
let pictures = [
  WidgetStore.Image(file(picture(60, 60, [red]), .png), isPNG: true),
  WidgetStore.Image(file(picture(60, 60, [green]), .png), isPNG: true),
  // Three bands, of which a square crop shows the one in the middle.
  WidgetStore.Image(file(picture(300, 100, [red, green, blue]), .png), isPNG: true),
]

// MARK: Reading

func reads(_ text: String, images: [String] = []) -> String {
  do {
    _ = try WidgetContent(WidgetContent.data(view: text, images: images))
    return "read"
  } catch let error as WidgetContentError {
    return error.what
  } catch {
    return "not decoded"
  }
}
let names = pictures.map(\.name)
let nested = { (depth: Int) in (1..<depth).reduce(text("a")) { inner, _ in column(inner) } }
let many = { (count: Int) in column((1..<count).map { _ in text("a") }.joined(separator: ",")) }
results["reads"] = [
  "a view": reads(view(entry(column(image(0, 20)))), images: names),
  "four deep": reads(view(entry(nested(4)))),
  "five deep": reads(view(entry(nested(5)))),
  "50 blocks": reads(view(entry(many(50)))),
  "51 blocks": reads(view(entry(many(51)))),
  "an image it doesn't have": reads(view(entry(image(3, 20))), images: names),
  "a file elsewhere": reads(view(entry(image(0, 20))), images: ["../../a.png"]),
  "another block": reads(view(entry("{\"type\":\"video\",\"fillWidth\":true,\"fillHeight\":true}"))),
  "a wrong color": reads(view(entry(text("a", ",\"color\":{\"light\":\"red\",\"dark\":\"#FFFFFFFF\"}")))),
  "a site": reads(view(entry(text("a"), ",\"route\":\"//example.com\""))),
  "no versions": reads(view()),
  "too much space": reads(view(entry(column(text("a"), "spacing=1000")))),
  "too long": reads(view(entry(text(String(repeating: "a", count: 501))))),
  "half a file": reads("{\"entries\":["),
]
// One that only its version tells apart.
results["another format"] = ["1", "2"].map { version in
  let written = WidgetContent.data(view: view(entry(text("a"))), images: [])
  let file = String(decoding: written, as: UTF8.self)
    .replacingOccurrences(of: "\"version\":1", with: "\"version\":\(version)")
  return (try? WidgetContent(Data(file.utf8))) == nil
}

// MARK: Links

results["links"] = ["/walks/today", "/a b?day=1&x=%2F#top", "/caf\u{e9}"].map {
  WidgetLink.url(route: $0).flatMap(WidgetLink.route) == $0
}
results["not links"] = [
  "https://example.com/walks", "angularlynx-widget://example.com/walks", "angularlynx-widget:walks",
  "angularlynx-widget:/walks%0A",
].map { WidgetLink.route(of: URL(string: $0)!) == nil }

// MARK: Saving

let store = WidgetStore(root: root.appendingPathComponent("widgets"))
func files(_ id: String) -> Int {
  (try? FileManager.default.contentsOfDirectory(atPath: store.folder(id).path).count) ?? 0
}
let first = view(entry(image(0, 20)))
var saved: [String] = []
saved.append("\(try store.write("walk", view: first, images: [pictures[0]])) \(files("walk"))")
// The same again.
saved.append("\(try store.write("walk", view: first, images: [pictures[0]])) \(files("walk"))")
// The last one's image stays for an extension that's drawing it, and then goes.
saved.append("\(try store.write("walk", view: first, images: [pictures[1]])) \(files("walk"))")
saved.append("\(try store.write("walk", view: first, images: [pictures[2]])) \(files("walk"))")
results["saved"] = saved
results["not saved"] = (try? store.write("walk", view: "{}", images: [])) == nil
results["kept"] = try store.read("walk")?.images == [pictures[2].name]
results["in a backup"] =
  try !store.root.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup!
results["cleared"] = [try store.clear("walk"), try store.clear("walk"), try store.read("walk") == nil]

// MARK: The app's images

func described(_ data: Data) -> String {
  let source = CGImageSourceCreateWithData(data as CFData, nil)!
  let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as! [CFString: Any]
  let place = properties[kCGImagePropertyGPSDictionary] == nil ? "" : " with its place"
  return "\(properties[kCGImagePropertyPixelWidth]!)x\(properties[kCGImagePropertyPixelHeight]!)\(place)"
}
func made(_ data: Data, _ width: Double, _ height: Double) -> String {
  guard let image = WidgetImage.file(data, boxWidth: width, boxHeight: height) else {
    return "none"
  }
  return "\(image.name.split(separator: ".")[1]) \(described(image.data))"
}
let photo = file(
  picture(1200, 600, [red]), .jpeg,
  [
    // On its side, as a phone held upright takes one.
    kCGImagePropertyOrientation: 6,
    kCGImagePropertyGPSDictionary: [
      kCGImagePropertyGPSLatitude: 51.5, kCGImagePropertyGPSLatitudeRef: "N",
      kCGImagePropertyGPSLongitude: 0.1, kCGImagePropertyGPSLongitudeRef: "W",
    ],
  ])
// A small file that takes far more memory once it's read.
let vast = { (width: Int) in
  file(
    CGContext(
      data: nil, width: width, height: 10_000, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue
    )!.makeImage()!, .png)
}
results["images"] = [
  "the photo's file": described(photo),
  "a photo": made(photo, 50, 100),
  "a small one": made(file(picture(40, 20, [red]), .png), 100, 100),
  "a cut-out": made(file(picture(40, 20, [red], alpha: true), .png), 100, 100),
  "a panorama": made(file(picture(3000, 100, [red]), .png), 10, 10),
  "100 megapixels": made(vast(10_000), 10, 10),
  "more than that": made(vast(10_001), 10, 10),
  "not an image": made(Data("no".utf8), 10, 10),
]

// MARK: The timeline

func timeline(_ id: String, at: Double = 0, pixels: Double = 1e6) -> String {
  let start = Date(timeIntervalSince1970: at)
  let line = WidgetProvider.timeline(
    id: id, store: store, size: "small", pixels: pixels, now: start)
  let entries = line.entries.map {
    "\(Int($0.date.timeIntervalSince1970))\($0.filled == nil ? " empty" : "")"
  }
  let dates = [start + 900, Date(timeIntervalSince1970: 1200)]
  let next =
    line.policy == .never
    ? "never"
    : dates.first { line.policy == .after($0) }.map { "at \(Int($0.timeIntervalSince1970))" } ?? "?"
  return "\(entries.joined(separator: ", ")), then \(next)"
}
let later = view(
  entry(image(0, 20)), entry(image(0, 20), at: 600_000), entry(image(0, 20), at: 1_200_000))
_ = try store.write("later", view: later, images: [pictures[0]])
var lines = [
  "now": timeline("later"),
  "between": timeline("later", at: 700),
  "after them all": timeline("later", at: 5000),
  "never filled": timeline("other"),
]
// Six versions that each take all the pixels there are for one.
_ = try store.write(
  "many",
  view: "{\"entries\":[\((0..<6).map { entry(image(0, 20), at: $0 * 300_000) }.joined(separator: ","))]}",
  images: [pictures[0]])
lines["with little memory"] = timeline("many", pixels: 1800)
let content = store.folder("later").appendingPathComponent("content.json")
try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: content.path)
lines["not readable now"] = timeline("later")
try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: content.path)
try FileManager.default.removeItem(
  at: store.folder("later").appendingPathComponent(pictures[0].name))
lines["without its image"] = timeline("later", at: 5000)
try Data("{".utf8).write(to: content)
lines["half a file"] = timeline("later")
results["timeline"] = lines
results["smaller"] = [
  WidgetImages.scale(pixels: 100, limit: 400), WidgetImages.scale(pixels: 400, limit: 100),
]

// MARK: Drawing

/// The colors at points of a widget 200 points wide and 100 tall, as "r", "g",
/// "b", "." for nothing, and otherwise the color itself.
@MainActor func draw(
  _ content: String, _ points: [(Int, Int)], dark: Bool = false, rightToLeft: Bool = false,
  padding: Int = 0
) throws -> String {
  _ = try store.write("draw", view: view(entry(content, padding: padding)), images: pictures)
  let saved = try store.read("draw")!
  let version = saved.versions[0]
  let images = WidgetImages(
    version.content, names: saved.images, folder: store.folder("draw"), limit: 1e6)!
  let filled = WidgetEntry.Filled(version: version, block: version.content, images: images)
  let renderer = ImageRenderer(
    content: WidgetView(name: "Walk", entry: WidgetEntry(date: Date(), filled: filled))
      .frame(width: 200, height: 100)
      .environment(\.colorScheme, dark ? .dark : .light)
      .environment(\.layoutDirection, rightToLeft ? .rightToLeft : .leftToRight))
  let image = renderer.cgImage!
  var bytes = [UInt8](repeating: 0, count: 200 * 100 * 4)
  let context = CGContext(
    data: &bytes, width: 200, height: 100, bitsPerComponent: 8, bytesPerRow: 800,
    space: CGColorSpace(name: CGColorSpace.sRGB)!,
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  context.draw(image, in: CGRect(x: 0, y: 0, width: 200, height: 100))
  return points.map { x, y in
    let part = bytes[(y * 800 + x * 4)..<(y * 800 + x * 4 + 4)].map { Double($0) / 255 }
    if part[3] < 0.05 { return "." }
    let strong = part.prefix(3).map { $0 > 0.8 }
    switch (strong, part[3] > 0.95) {
    case ([true, false, false], true): return "r"
    case ([false, true, false], true): return "g"
    case ([false, false, true], true): return "b"
    default: return "(\(part.map { String(format: "%.1f", $0) }.joined(separator: " ")))"
    }
  }.joined(separator: " ")
}
/// The corners and the middle.
let nine = [
  (5, 5), (100, 5), (195, 5), (5, 50), (100, 50), (195, 50), (5, 95), (100, 95), (195, 95),
]
MainActor.assumeIsolated {
  do {
    let two = "\(image(0, 20)),\(image(1, 20))"
    results["drawn"] = [
      "an image and one that fills": try draw(
        row("\(image(0, 20)),\(image(1))", "align=\"center\""),
        [(5, 5), (5, 50), (30, 5), (195, 95)]),
      "a row in order": try draw(row(two), [(5, 5), (25, 5), (45, 5)]),
      "a row from the right": try draw(
        row(two), [(195, 5), (175, 5), (155, 5)], rightToLeft: true),
      "a column with space": try draw(
        column(two, "spacing=10 padding=10"), [(5, 5), (15, 15), (15, 35), (15, 45)]),
      "at the end of a column": try draw(
        column(image(0, 20), "align=\"end\" justify=\"end\""), nine),
      "in the middle of a row": try draw(
        row(image(0, 20), "align=\"center\" justify=\"center\""), nine),
      "at both ends": try draw(row(two, "justify=\"between\" align=\"end\""), nine),
      "cropped to its middle": try draw(image(2, 40), [(2, 2), (20, 20), (38, 38), (45, 20)]),
      "all of it": try draw(image(1), nine),
      "in one color": try draw(
        image(0, 20, ",\"tint\":{\"light\":\"#00FF00FF\",\"dark\":\"#0000FFFF\"}"), [(5, 5)]),
      "in one color in dark mode": try draw(
        image(0, 20, ",\"tint\":{\"light\":\"#00FF00FF\",\"dark\":\"#0000FFFF\"}"), [(5, 5)],
        dark: true),
      "half done": try draw(column(progress(0.5)), [(50, 3), (150, 3), (50, 10)]),
      "half done from the right": try draw(
        column(progress(0.5)), [(50, 3), (150, 3)], rightToLeft: true),
      "a short bar": try draw(
        column(progress(1, fills: false)), [(50, 3), (99, 3), (105, 3)]),
      // Black in light mode, on nothing.
      "text beside what fills": try draw(
        row("\(text("IIIIIIII")),\(image(1))"), [(195, 5)]),
      "with space around it": try draw(image(1), [(5, 5), (100, 50)], padding: 10),
    ]
  } catch {
    results["drawn"] = "\(error)"
  }
}

print(
  String(
    decoding: try JSONSerialization.data(withJSONObject: results, options: [.sortedKeys]),
    as: UTF8.self))
`;

describe.runIf(hasSwift)("the widget extension's Swift", () => {
  let dir: string;
  let results: Record<string, unknown>;

  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-widget-swift-'));
    const main = path.join(dir, 'main.swift');
    writeFileSync(main, MAIN);
    const binary = path.join(dir, 'widgets');
    execFileSync(
      'xcrun',
      [
        'swiftc',
        '-swift-version',
        '5',
        '-target',
        `${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-macos15`,
        ...SOURCES,
        main,
        '-o',
        binary,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    results = JSON.parse(
      execFileSync(binary, [path.join(dir, 'data')], { encoding: 'utf8' }),
    );
  }, 180_000);

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('reads what the runtime sends, and nothing past its limits', () => {
    expect(results['reads']).toEqual({
      'a view': 'read',
      'four deep': 'read',
      'five deep': 'the number of blocks or images',
      '50 blocks': 'read',
      '51 blocks': 'the number of blocks or images',
      "an image it doesn't have": 'the number of blocks or images',
      'a file elsewhere': "an image's name",
      'another block': "a block's type",
      'a wrong color': 'a color',
      'a site': 'a route',
      'no versions': 'the number of versions',
      'too much space': 'spacing',
      'too long': 'text',
      'half a file': 'not decoded',
    });
    expect(results['another format']).toEqual([false, true]);
  });

  it('takes a route through the link of a tap, and nothing else', () => {
    expect(results['links']).toEqual([true, true, true]);
    expect(results['not links']).toEqual([true, true, true, true]);
  });

  it('saves a view with its images, once, and in no backup', () => {
    // Whether it changed anything, and the files there are.
    expect(results['saved']).toEqual(['true 2', 'false 2', 'true 3', 'true 3']);
    expect(results['not saved']).toBe(true);
    expect(results['kept']).toBe(true);
    expect(results['in a backup']).toBe(false);
    expect(results['cleared']).toEqual([true, false, true]);
  });

  it('makes an image no larger than its box, upright, and without its place', () => {
    expect(results['images']).toEqual({
      "the photo's file": '1200x600 with its place',
      'a photo': 'jpg 150x300',
      'a small one': 'jpg 40x20',
      'a cut-out': 'png 40x20',
      'a panorama': 'jpg 233x7',
      '100 megapixels': 'jpg 30x30',
      'more than that': 'none',
      'not an image': 'none',
    });
  });

  it('gives iOS the versions from now on, and says when to ask again', () => {
    expect(results['timeline']).toEqual({
      now: '0, 600, 1200, then never',
      between: '700, 1200, then never',
      'after them all': '5000, then never',
      'with little memory': '0, 300, 600, 900, then at 1200',
      'never filled': '0 empty, then never',
      'not readable now': '0 empty, then at 900',
      'without its image': '5000 empty, then never',
      'half a file': '0 empty, then never',
    });
    expect(results['smaller']).toEqual([1, 0.5]);
  });

  it('draws the blocks where Android draws them', () => {
    // The colors at points across the widget: `.` where there's nothing.
    expect(results['drawn']).toEqual({
      'an image and one that fills': '. r g g',
      'a row in order': 'r g .',
      'a row from the right': 'r g .',
      'a column with space': '. r . g',
      'at the end of a column': '. . . . . . . . r',
      'in the middle of a row': '. . . . r . . . .',
      'at both ends': '. . . . . . r . g',
      'cropped to its middle': 'g g g .',
      'all of it': 'g g g g g g g g g',
      'in one color': 'g',
      'in one color in dark mode': 'b',
      'half done': 'r (0.2 0.0 0.0 0.2) .',
      'half done from the right': '(0.2 0.0 0.0 0.2) r',
      'a short bar': 'r r .',
      'text beside what fills': 'g',
      'with space around it': '. g',
    });
  });
});
