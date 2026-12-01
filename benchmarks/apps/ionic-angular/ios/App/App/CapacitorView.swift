import SwiftUI
import Capacitor

// The SwiftUI view that holds the app's web view. It returns the app's own bridge view
// controller rather than CAPBridgeViewController, because that subclass registers the
// benchmark's plugin (see ViewController.swift).
public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        ViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}
