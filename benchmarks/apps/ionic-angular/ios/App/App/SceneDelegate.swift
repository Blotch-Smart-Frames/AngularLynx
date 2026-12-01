import UIKit

// Capacitor 9's SwiftUI `App` (App.swift) owns the window now, and its `.onOpenURL` and
// `.onContinueUserActivity` take the links. The class stays, empty, because AppDelegate names
// it as the scene's delegate; implementing the URL methods here would stop those modifiers firing.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {}
