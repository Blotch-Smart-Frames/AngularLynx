import Contacts
import Lynx
import PassKit
import UIKit

/// The native module behind the runtime's `LynxPay`, which calls it as
/// `NativeModules.AngularLynxPay` (from the background thread, where
/// NativeModules lives): Apple Pay.
///
/// `availability` says whether the person can pay this way. `pay` shows
/// Apple's sheet for an amount and calls back once with the payment, whose
/// token only the app's payment provider can decrypt, `{ closed: true }` when
/// the person closed the sheet, or `{ error, message }`, where `error` is
/// `unavailable`, `busy` or `failed`.
///
/// The sheet stays open while the app charges the card, and `complete` tells
/// it how that went, which it shows the person. It calls back once the sheet
/// has closed, or with another payment when the charge failed and the person
/// tried again, such as with another card, for the app to charge in turn.
///
/// The token is never logged, kept, or put in a message.
///
/// The sheet needs the `com.apple.developer.in-app-payments` entitlement,
/// which a free Personal Team can't sign, so the generator writes it, and
/// angular.json's `pay` to Info.plist's `AngularLynxPay`, and keeps this file
/// and PayButton only in an app with the option. LynxViewController registers
/// the module by its Objective-C name only when it's there, hence the `@objc`
/// name.
@objc(AngularLynxPayModule)
final class PayModule: NSObject, LynxModule, PKPaymentAuthorizationControllerDelegate {
  static var name: String { "AngularLynxPay" }

  static var methodLookup: [String: String] {
    [
      "availability": NSStringFromSelector(#selector(availability(_:))),
      "pay": NSStringFromSelector(#selector(pay(_:callback:))),
      "complete": NSStringFromSelector(#selector(complete(_:callback:))),
      "button": NSStringFromSelector(#selector(button)),
    ]
  }

  /// The open sheet. Held until it closes: its delegate is weak, and a
  /// released controller never calls back. This and the two below are read and
  /// written on the main thread only.
  private var sheet: PKPaymentAuthorizationController?

  /// The runtime's open call, `pay` or `complete`, or nil while the app
  /// charges the card.
  private var callback: LynxCallbackBlock?

  /// Tells the sheet how the charge went, while it waits to know.
  private var decide: ((PKPaymentAuthorizationResult) -> Void)?

  override init() {
    super.init()
  }

  // Swift can't import an optional initializer as optional, so Lynx's
  // initWithParam: is required here. Registered without a param, the module
  // ignores it.
  init(param: Any) {
    super.init()
  }

  /// The LynxView is going, as on a reload, and with it the page that would
  /// say how the charge went. Apple's sheet waits for that, so it's told the
  /// payment failed and closed, rather than left waiting for nobody.
  func destroy() {
    DispatchQueue.main.async {
      self.callback = nil
      self.decide?(PKPaymentAuthorizationResult(status: .failure, errors: nil))
      self.close([:])
    }
  }

  /// Returns `{ available: true }`: the shell registers `<pay-button>`
  /// (PayButton) with this module. The runtime calls it from Lynx's main
  /// thread as it makes the element.
  @objc func button() -> [String: Any] {
    ["available": true]
  }

  /// Calls back `{ availability }`: `ready` with a card the app takes in
  /// Wallet, `setupNeeded` without one, and `unsupported` where Apple Pay
  /// can't be used, such as with parental controls.
  @objc func availability(_ callback: @escaping LynxCallbackBlock) {
    callback(["availability": Self.availability])
  }

  private static var availability: String {
    guard PKPaymentAuthorizationController.canMakePayments() else { return "unsupported" }
    return PKPaymentAuthorizationController.canMakePayments(
      usingNetworks: networks, capabilities: capabilities) ? "ready" : "setupNeeded"
  }

  /// Shows the sheet for `order`: `{ amount, currency, items, email,
  /// shippingAddress, phone, billingAddress }`, whose amounts are decimal
  /// strings the runtime has checked.
  @objc func pay(_ order: [String: Any], callback: @escaping LynxCallbackBlock) {
    // Lynx calls modules off the main thread, and the sheet is UI.
    DispatchQueue.main.async {
      self.open(order, callback)
    }
  }

  private func open(_ order: [String: Any], _ callback: @escaping LynxCallbackBlock) {
    guard sheet == nil else {
      callback(["error": "busy", "message": "Another payment is still open."])
      return
    }
    switch Self.availability {
    case "unsupported":
      callback([
        "error": "unavailable",
        "message": "This device can't use Apple Pay, or doesn't allow it.",
      ])
      return
    case "setupNeeded":
      // Apple's way to add a card is Wallet, which this opens. The person
      // pays once they're back: nothing was paid for now, as when they close
      // Google Pay's sheet, which offers the same on Android.
      PKPassLibrary().openPaymentSetup()
      callback(["closed": true])
      return
    default:
      break
    }
    let sheet = PKPaymentAuthorizationController(paymentRequest: Self.request(order))
    sheet.delegate = self
    self.sheet = sheet
    self.callback = callback
    sheet.present { presented in
      DispatchQueue.main.async {
        // It can already have closed, or a new one opened in its place.
        guard !presented, self.sheet === sheet else { return }
        // Nothing is on screen to take away, so this doesn't wait for that.
        self.sheet = nil
        self.callback = nil
        callback([
          "error": "failed",
          "message":
            "Apple Pay's sheet didn't open. Check that the app is signed with the merchant ID in angular.json's pay.ios.merchantId.",
        ])
      }
    }
  }

  private static func request(_ order: [String: Any]) -> PKPaymentRequest {
    let request = PKPaymentRequest()
    request.merchantIdentifier = setting("merchantId")
    request.countryCode = setting("country")
    request.supportedNetworks = networks
    request.merchantCapabilities = capabilities
    request.currencyCode = order["currency"] as? String ?? ""
    let items = order["items"] as? [[String: Any]] ?? []
    // Apple reads the last line as the total, under the name of who is paid.
    request.paymentSummaryItems =
      items.map { line($0["label"] as? String ?? "", $0["amount"]) }
      + [line(setting("merchantName"), order["amount"])]
    var contact: Set<PKContactField> = []
    if order["email"] as? Bool == true {
      contact.insert(.emailAddress)
    }
    if order["shippingAddress"] as? Bool == true {
      contact.formUnion([.name, .postalAddress])
      if order["phone"] as? Bool == true {
        contact.insert(.phoneNumber)
      }
    }
    request.requiredShippingContactFields = contact
    if order["billingAddress"] as? Bool == true {
      request.requiredBillingContactFields = [.name, .postalAddress]
    }
    return request
  }

  /// `amount` always has a point for its decimals, whatever the phone's region
  /// writes, so it's read without one.
  private static func line(_ label: String, _ amount: Any?) -> PKPaymentSummaryItem {
    PKPaymentSummaryItem(
      label: label,
      amount: NSDecimalNumber(
        string: amount as? String ?? "", locale: Locale(identifier: "en_US_POSIX")))
  }

  /// The person paid. The sheet waits for `complete`, which the runtime calls
  /// once the app has charged the card.
  func paymentAuthorizationController(
    _ controller: PKPaymentAuthorizationController,
    didAuthorizePayment payment: PKPayment,
    handler completion: @escaping (PKPaymentAuthorizationResult) -> Void
  ) {
    let answer = Self.answer(payment)
    DispatchQueue.main.async {
      guard self.sheet === controller, let callback = self.callback else {
        completion(PKPaymentAuthorizationResult(status: .failure, errors: nil))
        return
      }
      guard let answer else {
        // There's nothing to charge. Apple says the Simulator doesn't do all
        // an iPhone does here, so the message names it.
        completion(PKPaymentAuthorizationResult(status: .failure, errors: nil))
        self.close([
          "error": "failed",
          "message":
            "Apple Pay gave no payment token. If this is the Simulator, try it on an iPhone, with one of Apple's sandbox accounts.",
        ])
        return
      }
      self.decide = completion
      self.callback = nil
      callback(["payment": answer])
    }
  }

  /// The person closed the sheet, or it closed itself after it showed that the
  /// charge went through.
  func paymentAuthorizationControllerDidFinish(_ controller: PKPaymentAuthorizationController) {
    DispatchQueue.main.async {
      guard self.sheet === controller else { return }
      self.close(["closed": true])
    }
  }

  /// Takes the sheet away, and then answers the open call, if there's one, so
  /// the app has its screen back by the time it hears.
  private func close(_ answer: [String: Any]) {
    let sheet = self.sheet
    let callback = self.callback
    self.sheet = nil
    self.callback = nil
    decide = nil
    sheet?.dismiss {
      callback?(answer)
    }
  }

  /// Tells the sheet how the charge went: `{ success, close }`. After a
  /// success it says so and closes. After a failure it says so and lets the
  /// person try again or close it, unless `close` takes it away.
  @objc func complete(_ outcome: [String: Any], callback: @escaping LynxCallbackBlock) {
    let success = outcome["success"] as? Bool == true
    let close = outcome["close"] as? Bool == true
    DispatchQueue.main.async {
      guard self.sheet != nil, let decide = self.decide else {
        // It closed while the app was charging the card.
        callback(["closed": true])
        return
      }
      self.decide = nil
      self.callback = callback
      decide(PKPaymentAuthorizationResult(status: success ? .success : .failure, errors: nil))
      if close {
        self.close(["closed": true])
      }
    }
  }

  func presentationWindow(for controller: PKPaymentAuthorizationController) -> UIWindow? {
    UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap(\.windows)
      .first(where: \.isKeyWindow)
  }

  /// The payment as `LynxPay` gives it to the app, or nil without a token.
  private static func answer(_ payment: PKPayment) -> [String: Any]? {
    // Apple's payment token is UTF-8 JSON, which the provider takes as it is.
    guard let token = String(data: payment.token.paymentData, encoding: .utf8), !token.isEmpty
    else { return nil }
    var answer: [String: Any] = ["token": token, "wallet": "applePay"]
    answer["card"] = payment.token.paymentMethod.displayName
    answer["network"] = payment.token.paymentMethod.network?.rawValue.lowercased()
    answer["email"] = payment.shippingContact?.emailAddress
    if let contact = payment.shippingContact, contact.postalAddress != nil {
      answer["shippingAddress"] = address(contact)
    }
    if let contact = payment.billingContact, contact.postalAddress != nil {
      answer["billingAddress"] = address(contact)
    }
    return answer
  }

  private static func address(_ contact: PKContact) -> [String: String] {
    let postal = contact.postalAddress
    let name = contact.name.map {
      PersonNameComponentsFormatter.localizedString(from: $0, style: .default)
    }
    let parts = [
      "name": name,
      "phone": contact.phoneNumber?.stringValue,
      "street": postal?.street,
      "city": postal?.city,
      "region": postal?.state,
      "postalCode": postal?.postalCode,
      "country": postal?.isoCountryCode.uppercased(),
    ]
    return parts.compactMapValues { $0 }.filter { !$0.value.isEmpty }
  }

  // MARK: angular.json's `pay`

  private static let settings =
    Bundle.main.object(forInfoDictionaryKey: "AngularLynxPay") as? [String: Any] ?? [:]

  private static func setting(_ key: String) -> String {
    settings[key] as? String ?? ""
  }

  private static var networks: [PKPaymentNetwork] {
    (settings["networks"] as? [String] ?? []).compactMap { network in
      switch network {
      case "amex": return .amex
      case "discover": return .discover
      case "interac": return .interac
      case "jcb": return .JCB
      case "mastercard": return .masterCard
      case "visa": return .visa
      default: return nil
      }
    }
  }

  /// Every provider takes 3-D Secure payments, and Apple requires it.
  private static let capabilities: PKMerchantCapability = .capability3DS
}
