import AppKit
import CoreLocation

final class LocationRequest: NSObject, NSApplicationDelegate, CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private var requestedAuthorization = false
    private var requestedLocation = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        manager.desiredAccuracy = kCLLocationAccuracyKilometer
        manager.delegate = self
        DispatchQueue.main.asyncAfter(deadline: .now() + 25) {
            let status = self.manager.authorizationStatus
            let needsPermission = status == .notDetermined || status == .denied || status == .restricted
            self.finish(["status": needsPermission ? "permission" : "unavailable"])
        }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        switch manager.authorizationStatus {
        case .notDetermined:
            guard !requestedAuthorization else { return }
            requestedAuthorization = true
            NSApp.activate()
            manager.requestWhenInUseAuthorization()
        case .authorizedAlways, .authorizedWhenInUse:
            guard !requestedLocation else { return }
            requestedLocation = true
            manager.requestLocation()
        case .denied, .restricted:
            finish(["status": "permission"])
        @unknown default:
            finish(["status": "unavailable"])
        }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let location = locations.last, location.horizontalAccuracy >= 0,
              abs(location.timestamp.timeIntervalSinceNow) <= 120,
              CLLocationCoordinate2DIsValid(location.coordinate) else {
            finish(["status": "unavailable"])
        }
        finish([
            "status": "ready",
            "latitude": location.coordinate.latitude,
            "longitude": location.coordinate.longitude,
        ])
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        let denied = (error as? CLError)?.code == .denied
        finish(["status": denied ? "permission" : "unavailable"])
    }

    private func finish(_ result: [String: Any]) -> Never {
        let data = try? JSONSerialization.data(withJSONObject: result)
        print(data.flatMap { String(data: $0, encoding: .utf8) } ?? #"{"status":"unavailable"}"#)
        exit(EXIT_SUCCESS)
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let request = LocationRequest()
app.delegate = request
app.run()
