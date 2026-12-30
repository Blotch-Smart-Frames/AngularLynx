/// What fixtures/live-activities.ts sends as `values`.
struct DeliveryValues: Codable, Hashable {
  let driver: String
  let stops: Int
}
