import Contacts
import Foundation
import Lynx

/// The native module behind the runtime's `LynxContacts` reading the address
/// book, which calls it as `NativeModules.AngularLynxContacts` (from the
/// background thread, where NativeModules lives). Android's shell has one of
/// the same name. Picking is `ContactPickerModule`'s, which needs no
/// permission.
///
/// - `permission` calls back `{ permission }`: `granted`, `limited` (the
///   person shared only some contacts, iOS 18 and later), `denied` or
///   `undetermined`, without asking.
/// - `requestPermission` shows iOS's prompt, if the person hasn't been
///   asked, and calls back `{ permission }` once they answer.
/// - `getAll` takes `{ fields }` (`phones`, `emails`, `postalAddresses`,
///   `birthday`), asks first if it needs to, and calls back
///   `{ permission, contacts }`, each contact `{ id, name, phones, emails,
///   postalAddresses, birthday? }` with only the lists of `fields` filled, and
///   the birthday as `{ month, day, year? }`, sorted as the Contacts app sorts them; or
///   `{ error: "permission-denied" }`.
/// - `watch` takes an id and options, and sends the runtime `DataWatches`'
///   event after each change until `unwatch` takes the id. The runtime calls
///   it only once the person has allowed access.
///
/// App Store Connect flags an app whose code uses `CNContactStore` without
/// `NSContactsUsageDescription` (ITMS-90683), which the generator writes only
/// for an app whose angular.json sets `permissions.contacts`, so it keeps
/// this file only then, and LynxViewController registers the class by its
/// Objective-C name instead of naming it.
@objc(AngularLynxContactsModule)
final class ContactsModule: NSObject, LynxContextModule {
  static var name: String { "AngularLynxContacts" }

  static var methodLookup: [String: String] {
    [
      "permission": NSStringFromSelector(#selector(permission(_:))),
      "requestPermission": NSStringFromSelector(#selector(requestPermission(_:))),
      "getAll": NSStringFromSelector(#selector(getAll(_:callback:))),
      "watch": NSStringFromSelector(#selector(watch(_:options:))),
      "unwatch": NSStringFromSelector(#selector(unwatch(_:))),
    ]
  }

  /// Reading every contact can take a while in a big address book, so it
  /// runs here rather than on Lynx's JavaScript thread.
  private let queue = DispatchQueue(label: "dev.angularlynx.contacts", qos: .userInitiated)

  /// Who hears about changes to the data this module reads.
  private let watches: DataWatches

  // Swift can't import an optional initializer as optional, so all of Lynx's
  // are required here. Registered without a param, the module ignores it.
  override init() {
    watches = DataWatches(module: Self.name)
    super.init()
  }

  init(param: Any) {
    watches = DataWatches(module: Self.name)
    super.init()
  }

  init(lynxContext context: LynxContext) {
    watches = DataWatches(module: Self.name, context: context)
    super.init()
  }

  init(lynxContext context: LynxContext, withParam param: Any) {
    watches = DataWatches(module: Self.name, context: context)
    super.init()
  }

  /// The LynxView is going.
  func destroy() {
    watches.removeAll()
  }

  @objc func permission(_ callback: @escaping LynxCallbackBlock) {
    callback(["permission": Self.currentPermission()])
  }

  @objc func requestPermission(_ callback: @escaping LynxCallbackBlock) {
    ask { callback(["permission": $0]) }
  }

  @objc func watch(_ id: Double, options: [String: Any]) {
    watches.add(id, for: [.CNContactStoreDidChange], keeping: CNContactStore())
  }

  @objc func unwatch(_ id: Double) {
    watches.remove(id)
  }

  @objc func getAll(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    let fields = Set(options["fields"] as? [String] ?? ["phones", "emails"])
    ask { permission in
      guard permission == "granted" || permission == "limited" else {
        callback([
          "error": "permission-denied",
          "message":
            "The person didn't allow the app to read their contacts. Only Settings can change that now.",
        ])
        return
      }
      self.queue.async {
        do {
          let contacts = try Self.read(fields)
          callback(["permission": permission, "contacts": contacts])
        } catch {
          callback(["error": "failed", "message": error.localizedDescription])
        }
      }
    }
  }

  /// Asks, if the person hasn't been asked, and calls back with the
  /// permission after.
  private func ask(_ done: @escaping (String) -> Void) {
    guard CNContactStore.authorizationStatus(for: .contacts) == .notDetermined else {
      done(Self.currentPermission())
      return
    }
    CNContactStore().requestAccess(for: .contacts) { _, _ in
      // The status says whether the person shared some contacts or all.
      done(Self.currentPermission())
    }
  }

  private static func currentPermission() -> String {
    let status = CNContactStore.authorizationStatus(for: .contacts)
    if #available(iOS 18.0, *), status == .limited {
      return "limited"
    }
    switch status {
    case .authorized: return "granted"
    case .notDetermined: return "undetermined"
    // Restricted is a policy on the phone, which the person can't change
    // in the app either.
    case .denied, .restricted: return "denied"
    @unknown default: return "denied"
    }
  }

  /// Every contact the app may read, with the keys `fields` need.
  private static func read(_ fields: Set<String>) throws -> [[String: Any]] {
    var keys: [CNKeyDescriptor] = [
      CNContactFormatter.descriptorForRequiredKeys(for: .fullName),
      CNContactOrganizationNameKey as CNKeyDescriptor,
    ]
    if fields.contains("phones") { keys.append(CNContactPhoneNumbersKey as CNKeyDescriptor) }
    if fields.contains("emails") { keys.append(CNContactEmailAddressesKey as CNKeyDescriptor) }
    if fields.contains("postalAddresses") {
      keys.append(CNContactPostalAddressesKey as CNKeyDescriptor)
    }
    if fields.contains("birthday") { keys.append(CNContactBirthdayKey as CNKeyDescriptor) }
    let request = CNContactFetchRequest(keysToFetch: keys)
    request.sortOrder = .userDefault
    // A contact linked across accounts (iCloud and Google, say) is one
    // contact, as the Contacts app shows it.
    request.unifyResults = true
    var contacts: [[String: Any]] = []
    try CNContactStore().enumerateContacts(with: request) { contact, _ in
      contacts.append(ContactPickerModule.describe(contact, fields: fields))
    }
    return contacts
  }
}
