import CoreLocation

/// Finds where the device is, once per request; asks for permission the first time.
@MainActor
final class LocationFinder: NSObject, CLLocationManagerDelegate {
    /// Why there is no position (LocationFailure in src/shared/deviceLocation.ts).
    enum Failure: String, Error {
        case denied, unavailable, timeout
    }

    private let manager = CLLocationManager()
    private var continuation: CheckedContinuation<CLLocation, Error>?
    private var timeoutTask: Task<Void, Never>?
    private var timeout: TimeInterval = 0

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyNearestTenMeters
    }

    func current(timeout: TimeInterval, maxAge: TimeInterval) async throws -> CLLocation {
        guard continuation == nil else { throw Failure.unavailable }
        if isAuthorized, let last = manager.location, last.horizontalAccuracy >= 0, -last.timestamp.timeIntervalSinceNow <= maxAge {
            return last
        }
        self.timeout = timeout
        return try await withCheckedThrowingContinuation { continuation in
            self.continuation = continuation
            if manager.authorizationStatus == .notDetermined {
                // Continues in locationManagerDidChangeAuthorization once the user has answered.
                manager.requestWhenInUseAuthorization()
            } else {
                start()
            }
        }
    }

    private var isAuthorized: Bool {
        manager.authorizationStatus == .authorizedWhenInUse || manager.authorizationStatus == .authorizedAlways
    }

    private func start() {
        guard isAuthorized else { return finish(.failure(Failure.denied)) }
        // Counts from here, so the time spent on the permission prompt doesn't.
        guard timeoutTask == nil else { return }
        let nanoseconds = UInt64(timeout * 1_000_000_000)
        timeoutTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: nanoseconds)
            if !Task.isCancelled { self?.finish(.failure(Failure.timeout)) }
        }
        manager.requestLocation()
    }

    private func finish(_ result: Result<CLLocation, Error>) {
        timeoutTask?.cancel()
        timeoutTask = nil
        guard let continuation else { return }
        self.continuation = nil
        manager.stopUpdatingLocation()
        continuation.resume(with: result)
    }

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        Task { @MainActor in
            // Also called when the manager is created, before anything is asked.
            guard self.continuation != nil, self.manager.authorizationStatus != .notDetermined else { return }
            self.start()
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let location = locations.last, location.horizontalAccuracy >= 0 else { return }
        Task { @MainActor in self.finish(.success(location)) }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        let denied = (error as? CLError)?.code == .denied
        Task { @MainActor in self.finish(.failure(denied ? Failure.denied : Failure.unavailable)) }
    }
}
