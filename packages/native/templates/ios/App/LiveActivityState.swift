import Foundation

/// What a live activity shows, as `LynxLiveActivities` was given it: what an
/// app's own Swift reads from `context.state`.
///
/// The app and the extension that draws are both built from this file.
struct LiveActivityState<Values: Codable & Hashable>: Codable, Hashable {
  let title: String
  let text: String?
  /// A few letters, for the smallest places of the Dynamic Island.
  let shortText: String?
  /// From 0 to 1.
  let progress: Double?
  /// When it's over. It may have passed: give it to `countdown`.
  let endsAt: Date?
  /// The app's own, from its Values struct.
  let values: Values

  private enum Key: String, CodingKey {
    case title, text, shortText, progress, endsAt, values
  }

  init(from decoder: Decoder) throws {
    let fields = try decoder.container(keyedBy: Key.self)
    title = try fields.decode(String.self, forKey: .title)
    text = try fields.decodeIfPresent(String.self, forKey: .text)
    shortText = try fields.decodeIfPresent(String.self, forKey: .shortText)
    progress = try fields.decodeIfPresent(Double.self, forKey: .progress)
    // A number of milliseconds, as JavaScript counts them. Swift would read a
    // Date as seconds from another year.
    endsAt = try fields.decodeIfPresent(Double.self, forKey: .endsAt)
      .map { Date(timeIntervalSince1970: $0 / 1000) }
    if fields.contains(.values) {
      values = try fields.decode(Values.self, forKey: .values)
    } else {
      // As if they were empty, which a struct of optionals takes.
      do {
        values = try JSONDecoder().decode(Values.self, from: Data("{}".utf8))
      } catch {
        throw DecodingError.keyNotFound(
          Key.values, .init(codingPath: [], debugDescription: "There are no values."))
      }
    }
  }

  func encode(to encoder: Encoder) throws {
    var fields = encoder.container(keyedBy: Key.self)
    try fields.encode(title, forKey: .title)
    try fields.encodeIfPresent(text, forKey: .text)
    try fields.encodeIfPresent(shortText, forKey: .shortText)
    try fields.encodeIfPresent(progress, forKey: .progress)
    try fields.encodeIfPresent(
      endsAt.map { ($0.timeIntervalSince1970 * 1000).rounded() }, forKey: .endsAt)
    if !(values is NoLiveActivityValues) {
      try fields.encode(values, forKey: .values)
    }
  }

  /// The time until `endsAt`, for `Text(timerInterval:)`, which counts it down
  /// without the app. It stops at zero.
  var countdown: ClosedRange<Date>? {
    endsAt.map { min(Date(), $0)...$0 }
  }
}

/// The values of a kind without a Values struct.
struct NoLiveActivityValues: Codable, Hashable {}

/// Why a call of `LynxLiveActivities` failed, as the runtime knows it.
struct LiveActivityFailure: Error, Equatable {
  let code: String
  var message: String?
}

extension LiveActivityState {
  /// What the runtime sent, before iOS has it: an extension that couldn't read
  /// it would show nothing, and nobody would hear of it.
  static func read(_ content: String) throws -> Self {
    do {
      return try JSONDecoder().decode(Self.self, from: Data(content.utf8))
    } catch let error as DecodingError {
      throw LiveActivityFailure(code: "invalid-values", message: message(error))
    }
  }

  /// Names the value, and nothing of what's in it.
  private static func message(_ error: DecodingError) -> String {
    let place = { (path: [CodingKey]) in
      path.map { $0.intValue.map { "[\($0)]" } ?? ".\($0.stringValue)" }.joined().dropFirst()
    }
    switch error {
    case .keyNotFound(let key, let context):
      return "\(place(context.codingPath + [key])) is missing, which this activity's Swift needs."
    case .typeMismatch(let type, let context), .valueNotFound(let type, let context):
      return "\(place(context.codingPath)) has to be \(type) for this activity's Swift."
    default:
      // Swift doesn't say which one, such as of a fraction for an Int.
      return "This activity's Swift can't read its values. A number with a fraction needs a Double."
    }
  }
}
