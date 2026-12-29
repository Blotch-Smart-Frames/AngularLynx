import SwiftUI

@main
struct CookApp: App {
  @StateObject private var phone = Phone()

  var body: some Scene {
    WindowGroup {
      if let recipe = phone.recipe {
        Button("\(recipe.name) is done") { phone.done(recipe) }
      } else {
        Text("Open a recipe on your phone")
      }
    }
  }
}
