import UIKit

/// Lets work that has started finish after the app leaves the screen.
@MainActor
enum BackgroundTask {
    private final class Box: @unchecked Sendable {
        var id = UIBackgroundTaskIdentifier.invalid
    }

    static func begin(_ name: String) -> UIBackgroundTaskIdentifier {
        let box = Box()
        box.id = UIApplication.shared.beginBackgroundTask(withName: name) {
            UIApplication.shared.endBackgroundTask(box.id)
            box.id = .invalid
        }
        return box.id
    }

    static func end(_ id: UIBackgroundTaskIdentifier) {
        if id != .invalid { UIApplication.shared.endBackgroundTask(id) }
    }
}
