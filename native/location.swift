import AppKit
import CoreLocation

final class LocationRequest: NSObject, NSApplicationDelegate, CLLocationManagerDelegate, NSWindowDelegate {
    private let manager = CLLocationManager()
    private let manual = CommandLine.arguments.contains("--authorize")
    private let canPrompt = CommandLine.arguments.contains("--prompt") || CommandLine.arguments.contains("--authorize")
    private var startedLocation = false
    private var completed = false
    private var window: NSWindow?
    private var guidance: NSTextField?

    func applicationDidFinishLaunching(_ notification: Notification) {
        manager.desiredAccuracy = kCLLocationAccuracyKilometer
        manager.delegate = self
        handleAuthorization()
        DispatchQueue.main.asyncAfter(deadline: .now() + (manual ? 90 : 25)) {
            guard !self.completed else { return }
            let status = self.manager.authorizationStatus
            let needsPermission = status == .notDetermined || status == .denied || status == .restricted
            self.finish(["status": needsPermission ? "permission" : "unavailable"])
        }
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        if window != nil { handleAuthorization() }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        handleAuthorization()
    }

    private func handleAuthorization() {
        guard !completed else { return }
        switch manager.authorizationStatus {
        case .notDetermined:
            guard canPrompt else { finish(["status": "permission"]); return }
            if window == nil { showWindow("macOS 위치 권한 창에서 허용 여부를 선택하세요.") }
            guard NSApp.isActive, !startedLocation else { return }
            startedLocation = true
            manager.requestWhenInUseAuthorization()
            // Starting a location service also requests authorization on macOS.
            manager.startUpdatingLocation()
        case .authorizedAlways, .authorizedWhenInUse:
            guard !startedLocation else { return }
            startedLocation = true
            if manual { showWindow("Mac의 위치를 확인하는 중입니다.") }
            manager.requestLocation()
        case .denied, .restricted:
            finish(["status": "permission"])
        @unknown default:
            finish(["status": "unavailable"])
        }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard !completed else { return }
        guard let location = locations.last, location.horizontalAccuracy >= 0,
              abs(location.timestamp.timeIntervalSinceNow) <= 120,
              CLLocationCoordinate2DIsValid(location.coordinate) else {
            finish(["status": "unavailable"])
            return
        }
        finish([
            "status": "ready",
            "latitude": location.coordinate.latitude,
            "longitude": location.coordinate.longitude,
        ])
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        guard !completed, manager.authorizationStatus != .notDetermined else { return }
        let denied = (error as? CLError)?.code == .denied
        if (error as? CLError)?.code == .locationUnknown { return }
        finish(["status": denied ? "permission" : "unavailable"])
    }

    func windowWillClose(_ notification: Notification) {
        if manual { exit(EXIT_SUCCESS) }
        finish(["status": "permission"])
    }

    private func showWindow(_ message: String) {
        if let guidance { guidance.stringValue = message; return }
        let panel = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 440, height: 130),
                             styleMask: [.titled, .closable], backing: .buffered, defer: false)
        let label = NSTextField(wrappingLabelWithString: message)
        label.frame = NSRect(x: 24, y: 21, width: 392, height: 88)
        label.font = .systemFont(ofSize: 15)
        panel.contentView?.addSubview(label)
        panel.title = "Stream Deck Location"
        panel.isReleasedWhenClosed = false
        panel.delegate = self
        guidance = label
        window = panel
        NSApp.setActivationPolicy(.regular)
        panel.center()
        panel.makeKeyAndOrderFront(nil)
        NSApp.activate()
    }

    private func finish(_ result: [String: Any]) {
        guard !completed else { return }
        completed = true
        manager.stopUpdatingLocation()
        if manual {
            let message: String
            switch result["status"] as? String {
            case "ready": message = "Mac 위치를 확인했습니다. 창을 닫고 대시보드를 새로고침하세요."
            case "permission": message = "Mac의 시스템 설정 → 개인정보 보호 및 보안 → 위치 서비스에서 Stream Deck Location을 허용하세요."
            default: message = "현재 위치를 얻지 못했습니다. 위치 서비스와 Wi-Fi를 확인한 뒤 다시 실행하세요."
            }
            showWindow(message)
            return
        }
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
