import Lynx
import StoreKit
import UIKit

/// StoreKit 2's side of the runtime's `LynxPurchases`: it hears the
/// transactions the App Store hands the app on its own, and reads what the
/// person owns.
///
/// Apple asks an app to listen to `Transaction.updates` for as long as it
/// runs: a purchase approved later (Ask to Buy), a renewal, a refund, or a
/// purchase made on another device arrives there, and one the app doesn't
/// finish arrives again at the next launch. The listener starts with the
/// module, which the runtime calls as the app starts to read the
/// entitlements.
final class PurchasesCenter {
  static let shared = PurchasesCenter()

  /// The global event that says what the person owns has changed. It
  /// carries nothing: the runtime answers by reading the entitlements.
  static let event = "angularLynxPurchases"

  private var updates: Task<Void, Never>?

  private init() {
    updates = Task.detached {
      for await result in Transaction.updates {
        guard case .verified(let transaction) = result else { continue }
        await Self.finishIfDelivered(transaction)
        Self.tell()
      }
    }
  }

  /// Starts the listener, which `shared` does once.
  func start() {}

  /// Finishes a transaction the app has nothing left to do for: every one
  /// but a consumable's. StoreKit hands an unfinished transaction to the
  /// app again at each launch, and a consumable's stays unfinished until
  /// the app credits it and calls `finish` with `consume`, so a crash
  /// between paying and crediting loses nothing. A non-consumable or a
  /// subscription is in `Transaction.currentEntitlements` either way.
  static func finishIfDelivered(_ transaction: Transaction) async {
    if transaction.productType != .consumable {
      await transaction.finish()
    }
  }

  /// Tells the runtime the person's purchases changed. Before the LynxView
  /// exists there's nobody to tell, and the runtime reads them as it
  /// starts.
  static func tell() {
    DispatchQueue.main.async {
      LinkCenter.shared.lynxView?.sendGlobalEvent(event, withParams: [])
    }
  }

  /// What the person owns: the verified transactions in
  /// `currentEntitlements` (non-consumables, the subscriptions in their
  /// period, non-renewing subscriptions), and the consumables not yet
  /// finished, newest first.
  static func entitlements() async -> [[String: Any]] {
    var owned: [(Date, [String: Any])] = []
    var seen = Set<UInt64>()
    for await result in Transaction.currentEntitlements {
      guard case .verified(let transaction) = result, transaction.revocationDate == nil else {
        continue
      }
      seen.insert(transaction.id)
      owned.append((transaction.purchaseDate, encode(transaction, token: result.jwsRepresentation)))
    }
    for await result in Transaction.unfinished {
      guard case .verified(let transaction) = result,
        transaction.productType == .consumable,
        transaction.revocationDate == nil,
        !seen.contains(transaction.id)
      else { continue }
      seen.insert(transaction.id)
      owned.append((transaction.purchaseDate, encode(transaction, token: result.jwsRepresentation)))
    }
    return owned.sorted { $0.0 > $1.0 }.map { $0.1 }
  }

  /// A transaction as the runtime reads a purchase: its times in
  /// milliseconds since 1970, and the JWS Apple signed it as, which the
  /// app's server verifies.
  static func encode(_ transaction: Transaction, token: String) -> [String: Any] {
    var purchase: [String: Any] = [
      "id": String(transaction.id),
      "productId": transaction.productID,
      "purchasedAt": transaction.purchaseDate.timeIntervalSince1970 * 1000,
      "token": token,
      "quantity": transaction.purchasedQuantity,
    ]
    if let expires = transaction.expirationDate {
      purchase["expiresAt"] = expires.timeIntervalSince1970 * 1000
    }
    return purchase
  }

  /// A product as the runtime reads one.
  static func encode(_ product: Product) -> [String: Any] {
    var encoded: [String: Any] = [
      "id": product.id,
      "type": product.type == .autoRenewable ? "subscription" : "oneTime",
      "title": product.displayName,
      "description": product.description,
      "displayPrice": product.displayPrice,
      "price": NSDecimalNumber(decimal: product.price).doubleValue,
      "currency": product.priceFormatStyle.currencyCode,
    ]
    if product.type == .autoRenewable, let period = product.subscription?.subscriptionPeriod {
      let unit: String
      switch period.unit {
      case .day: unit = "day"
      case .week: unit = "week"
      case .month: unit = "month"
      case .year: unit = "year"
      @unknown default: unit = "month"
      }
      encoded["subscriptionPeriod"] = ["unit": unit, "value": period.value]
    }
    return encoded
  }

  /// The answer for a StoreKit error, with the code the runtime knows it
  /// by.
  static func failure(_ error: Error) -> [String: Any] {
    var code = "failed"
    if let error = error as? StoreKitError {
      switch error {
      case .networkError: code = "network"
      case .notAvailableInStorefront: code = "notFound"
      case .notEntitled: code = "notAllowed"
      default: break
      }
    } else if let error = error as? Product.PurchaseError {
      switch error {
      case .productUnavailable: code = "notFound"
      case .purchaseNotAllowed: code = "notAllowed"
      default: break
      }
    }
    return ["error": code, "message": error.localizedDescription]
  }

  /// The window scene in the foreground, which iOS 17 shows the purchase
  /// sheet over.
  @MainActor static func activeScene() -> UIWindowScene? {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    return scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first
  }
}

/// The native module behind the runtime's `LynxPurchases`, which calls it as
/// `NativeModules.AngularLynxPurchases` (from the background thread, where
/// NativeModules lives). Android's shell has one of the same name.
///
/// - `products({ ids })` answers `{ products }`: each product the App Store
///   sells here, as `{ id, type, title, description, displayPrice, price,
///   currency, subscriptionPeriod? }`.
/// - `purchase({ productId })` shows the App Store's sheet and answers
///   `{ status: 'purchased', purchase }`, `{ status: 'pending' }` or
///   `{ status: 'canceled' }`.
/// - `finish({ id, consume })` finishes a consumable's transaction when
///   `consume` is true, and answers `{}`.
/// - `restore()` syncs with the App Store and answers `{ purchases }`.
/// - `entitlements()` answers `{ purchases }`: what the person owns.
///
/// Each purchase is `{ id, productId, purchasedAt, expiresAt?, token,
/// quantity }`, `token` being the transaction's JWS. A call that fails
/// answers `{ error, message }`, `error` being `notAllowed`, `notFound`,
/// `network` or `failed`. The module sends the `angularLynxPurchases` global
/// event when what the person owns changes.
///
/// The generator leaves this file out of an app whose angular.json doesn't
/// set `inAppPurchases`, and LynxViewController registers the module by its
/// Objective-C name only when it's there, hence the `@objc` name.
@objc(AngularLynxPurchasesModule)
final class PurchasesModule: NSObject, LynxModule {
  static var name: String { "AngularLynxPurchases" }

  static var methodLookup: [String: String] {
    [
      "products": NSStringFromSelector(#selector(products(_:callback:))),
      "purchase": NSStringFromSelector(#selector(purchase(_:callback:))),
      "finish": NSStringFromSelector(#selector(finish(_:callback:))),
      "restore": NSStringFromSelector(#selector(restore(_:))),
      "entitlements": NSStringFromSelector(#selector(entitlements(_:))),
    ]
  }

  override init() {
    super.init()
    PurchasesCenter.shared.start()
  }

  // Swift can't import an optional initializer as optional, so Lynx's
  // initWithParam: is required here. Registered without a param, the module
  // ignores it.
  init(param: Any) {
    super.init()
    PurchasesCenter.shared.start()
  }

  @objc func products(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    let ids = (options["ids"] as? [Any])?.compactMap { $0 as? String } ?? []
    Task {
      do {
        let products = try await Product.products(for: ids)
        callback(["products": products.map(PurchasesCenter.encode)])
      } catch {
        callback(PurchasesCenter.failure(error))
      }
    }
  }

  @objc func purchase(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    guard let id = options["productId"] as? String else {
      callback(["error": "failed", "message": "purchase() needs a product ID."])
      return
    }
    Task {
      do {
        guard AppStore.canMakePayments else {
          callback([
            "error": "notAllowed",
            "message": "This person can't pay in apps: Screen Time or a profile forbids it.",
          ])
          return
        }
        guard let product = try await Product.products(for: [id]).first else {
          callback([
            "error": "notFound",
            "message": "The App Store sells no product \(id) here.",
          ])
          return
        }
        let result: Product.PurchaseResult
        if #available(iOS 17.0, *), let scene = await PurchasesCenter.activeScene() {
          // From iOS 17 the sheet is shown over a scene the app names; the
          // older call finds one itself.
          result = try await product.purchase(confirmIn: scene)
        } else {
          result = try await product.purchase()
        }
        switch result {
        case .success(let verification):
          guard case .verified(let transaction) = verification else {
            callback([
              "error": "failed",
              "message": "StoreKit couldn't verify the App Store signed the purchase.",
            ])
            return
          }
          await PurchasesCenter.finishIfDelivered(transaction)
          PurchasesCenter.tell()
          callback([
            "status": "purchased",
            "purchase": PurchasesCenter.encode(transaction, token: verification.jwsRepresentation),
          ])
        case .pending:
          callback(["status": "pending"])
        case .userCancelled:
          callback(["status": "canceled"])
        @unknown default:
          callback(["error": "failed", "message": "StoreKit ended the purchase in a way this shell doesn't know."])
        }
      } catch StoreKitError.userCancelled {
        callback(["status": "canceled"])
      } catch {
        callback(PurchasesCenter.failure(error))
      }
    }
  }

  @objc func finish(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    let id = options["id"] as? String
    let consume = options["consume"] as? Bool ?? false
    Task {
      // Only a consumable's transaction is left unfinished (see
      // finishIfDelivered), and finishing it is what consumes it, so
      // without `consume` there's nothing to do.
      guard consume else {
        callback([:])
        return
      }
      for await result in Transaction.unfinished {
        guard case .verified(let transaction) = result, String(transaction.id) == id else {
          continue
        }
        await transaction.finish()
        PurchasesCenter.tell()
        callback([:])
        return
      }
      // Consumed already, or not a consumable (whose transaction the shell
      // finished as it went through): Android's consume fails the same way,
      // so the app hears it on both.
      callback([
        "error": "notFound",
        "message": "There's no unconsumed purchase \(id ?? "") to consume.",
      ])
    }
  }

  @objc func restore(_ callback: @escaping LynxCallbackBlock) {
    Task {
      do {
        try await AppStore.sync()
      } catch StoreKitError.userCancelled {
        // The person didn't sign in: what they own stays as it was.
      } catch {
        callback(PurchasesCenter.failure(error))
        return
      }
      callback(["purchases": await PurchasesCenter.entitlements()])
    }
  }

  @objc func entitlements(_ callback: @escaping LynxCallbackBlock) {
    Task {
      callback(["purchases": await PurchasesCenter.entitlements()])
    }
  }
}
