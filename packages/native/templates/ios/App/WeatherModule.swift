import CoreLocation
import Foundation
import Lynx
import WeatherKit

/// The native module behind the runtime's `LynxWeather`, which calls it as
/// `NativeModules.AngularLynxWeather` (from the background thread, where
/// NativeModules lives).
///
/// `forecast` takes `{ latitude, longitude, hourlyStart?, hourlyEnd?, daily }`
/// and answers with Apple's forecast in the shape of its web API, which the
/// runtime reads on Android: `{ currentWeather, forecastHourly?,
/// forecastDaily?, attribution? }`, with the web API's names, units and dates.
/// So one reader in the runtime checks both. When it can't, it answers
/// `{ error, message? }`, with `unsupported` before iOS 16, which has no
/// WeatherKit, `refused` for an app that isn't set up for it, `network`, or
/// `failed`.
///
/// It takes a place and never looks for the phone, so it asks the person for
/// nothing.
///
/// The generator leaves this file, and the entitlement WeatherKit needs, out
/// of an app whose angular.json doesn't set `weather`. LynxViewController
/// registers the module by its Objective-C name only when it's there, hence
/// the `@objc` name.
@objc(AngularLynxWeatherModule)
final class WeatherModule: NSObject, LynxModule {
  static var name: String { "AngularLynxWeather" }

  static var methodLookup: [String: String] {
    ["forecast": NSStringFromSelector(#selector(forecast(_:callback:)))]
  }

  // Swift can't import an optional initializer as optional, so all of Lynx's
  // are required here. Registered without a param, the module ignores it.
  override init() {
    super.init()
  }

  init(param: Any) {
    super.init()
  }

  @objc func forecast(_ request: [String: Any], callback: @escaping LynxCallbackBlock) {
    guard #available(iOS 16, *) else {
      callback(["error": "unsupported"])
      return
    }
    guard let latitude = request["latitude"] as? Double,
      let longitude = request["longitude"] as? Double
    else {
      callback(["error": "failed", "message": "forecast() needs a place."])
      return
    }
    let place = CLLocation(latitude: latitude, longitude: longitude)
    var hours: DateInterval?
    if let start = Forecasts.date(request["hourlyStart"]),
      let end = Forecasts.date(request["hourlyEnd"]), start < end
    {
      hours = DateInterval(start: start, end: end)
    }
    let daily = request["daily"] as? Bool ?? false
    Task {
      do {
        callback(try await Forecasts.read(at: place, hours: hours, daily: daily))
      } catch {
        callback(Forecasts.failure(error))
      }
    }
  }
}

/// Reads WeatherKit, and writes what it says as Apple's web API does.
@available(iOS 16, *)
private enum Forecasts {
  /// Asks for everything at once, so it's one request.
  static func read(
    at place: CLLocation, hours: DateInterval?, daily: Bool
  ) async throws -> [String: Any] {
    let service = WeatherService.shared
    // A forecast without the logos still has the service's name and link,
    // which the runtime knows.
    async let attribution = try? service.attribution
    let current: CurrentWeather
    var hourForecast: Forecast<HourWeather>?
    var dayForecast: Forecast<DayWeather>?
    if let hours {
      let hourly = WeatherQuery.hourly(startDate: hours.start, endDate: hours.end)
      if daily {
        (current, hourForecast, dayForecast) = try await service.weather(
          for: place, including: .current, hourly, .daily)
      } else {
        (current, hourForecast) = try await service.weather(
          for: place, including: .current, hourly)
      }
    } else if daily {
      (current, dayForecast) = try await service.weather(
        for: place, including: .current, .daily)
    } else {
      current = try await service.weather(for: place, including: .current)
    }

    var answer: [String: Any] = ["currentWeather": encode(current)]
    if let hourForecast {
      answer["forecastHourly"] = [
        "metadata": encode(hourForecast.metadata), "hours": hourForecast.map(encode),
      ]
    }
    if let dayForecast {
      answer["forecastDaily"] = [
        "metadata": encode(dayForecast.metadata), "days": dayForecast.map(encode),
      ]
    }
    if let attribution = await attribution {
      answer["attribution"] = [
        "serviceName": attribution.serviceName,
        "legalPageURL": attribution.legalPageURL.absoluteString,
        // Light and dark are the backgrounds they're for.
        "logoLight": attribution.combinedMarkLightURL.absoluteString,
        "logoDark": attribution.combinedMarkDarkURL.absoluteString,
      ]
    }
    return answer
  }

  static func date(_ value: Any?) -> Date? {
    guard let text = value as? String else { return nil }
    return try? Date(text, strategy: .iso8601)
  }

  /// Says what went wrong by the error's domain and code alone: its own words
  /// could name the place.
  static func failure(_ error: Error) -> [String: Any] {
    if case WeatherError.permissionDenied = error { return ["error": "refused"] }
    var chain: [NSError] = []
    var next: NSError? = error as NSError
    while let one = next {
      chain.append(one)
      next = one.userInfo[NSUnderlyingErrorKey] as? NSError
    }
    if chain.contains(where: { $0.domain == NSURLErrorDomain }) {
      return ["error": "network"]
    }
    // WeatherKit signs the app in by itself, and Apple documents no error for
    // when it can't. This is the one that apps get whose App ID or
    // entitlement isn't set up.
    if chain.contains(where: { $0.domain.contains("JWTAuthenticator") }) {
      return ["error": "refused"]
    }
    let codes = chain.map { "\($0.domain) \($0.code)" }.joined(separator: ", ")
    return ["error": "failed", "message": "WeatherKit couldn't get the weather: \(codes)."]
  }

  private static func encode(_ metadata: WeatherMetadata) -> [String: Any] {
    [
      "readTime": metadata.date.formatted(.iso8601),
      "expireTime": metadata.expirationDate.formatted(.iso8601),
    ]
  }

  private static func encode(_ now: CurrentWeather) -> [String: Any] {
    [
      "metadata": encode(now.metadata),
      "asOf": now.date.formatted(.iso8601),
      "conditionCode": now.condition.rawValue,
      "daylight": now.isDaylight,
      "temperature": celsius(now.temperature),
      "temperatureApparent": celsius(now.apparentTemperature),
      "humidity": now.humidity,
      "uvIndex": now.uvIndex.value,
      "windSpeed": kilometersPerHour(now.wind.speed),
      "windDirection": now.wind.direction.converted(to: .degrees).value,
    ]
  }

  private static func encode(_ hour: HourWeather) -> [String: Any] {
    [
      "forecastStart": hour.date.formatted(.iso8601),
      "conditionCode": hour.condition.rawValue,
      "daylight": hour.isDaylight,
      "temperature": celsius(hour.temperature),
      "temperatureApparent": celsius(hour.apparentTemperature),
      "humidity": hour.humidity,
      "precipitationChance": hour.precipitationChance,
      "uvIndex": hour.uvIndex.value,
      "windSpeed": kilometersPerHour(hour.wind.speed),
      "windDirection": hour.wind.direction.converted(to: .degrees).value,
    ]
  }

  private static func encode(_ day: DayWeather) -> [String: Any] {
    var fields: [String: Any] = [
      "forecastStart": day.date.formatted(.iso8601),
      "conditionCode": day.condition.rawValue,
      "temperatureMax": celsius(day.highTemperature),
      "temperatureMin": celsius(day.lowTemperature),
      "precipitationChance": day.precipitationChance,
      "maxUvIndex": day.uvIndex.value,
    ]
    // Near the poles the sun doesn't rise or set on some days.
    fields["sunrise"] = day.sun.sunrise?.formatted(.iso8601)
    fields["sunset"] = day.sun.sunset?.formatted(.iso8601)
    return fields
  }

  private static func celsius(_ temperature: Measurement<UnitTemperature>) -> Double {
    temperature.converted(to: .celsius).value
  }

  private static func kilometersPerHour(_ speed: Measurement<UnitSpeed>) -> Double {
    speed.converted(to: .kilometersPerHour).value
  }
}
