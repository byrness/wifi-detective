// Reads the name of the Wi-Fi network this Mac is on. macOS only gives it to apps with Location access, so this
// small helper app asks for that access. It never reads where you are.
//
//   read     Prints {"access": ..., "ssid": ...} and exits. Never asks for anything.
//   request  Asks for access if it hasn't been asked, then writes the same answer to $WIFI_NAME_ANSWER. Has to be
//            started with `open`, as an app, for macOS to show the question.
import AppKit
import CoreLocation
import CoreWLAN

func accessName(_ status: CLAuthorizationStatus) -> String {
  if !CLLocationManager.locationServicesEnabled() { return "denied" }
  switch status {
  case .authorizedAlways, .authorizedWhenInUse: return "allowed"
  case .denied: return "denied"
  case .restricted: return "restricted"
  default: return "not-asked"
  }
}

func answer(_ manager: CLLocationManager) -> Data {
  let access = accessName(manager.authorizationStatus)
  let ssid: Any = access == "allowed" ? (CWWiFiClient.shared().interface()?.ssid() ?? NSNull()) : NSNull()
  return try! JSONSerialization.data(withJSONObject: ["access": access, "ssid": ssid])
}

final class Asker: NSObject, NSApplicationDelegate, CLLocationManagerDelegate {
  let manager = CLLocationManager()

  func applicationDidFinishLaunching(_ notification: Notification) {
    manager.delegate = self
    if manager.authorizationStatus == .notDetermined {
      manager.requestWhenInUseAuthorization()
      // Don't wait forever if the question is ignored
      DispatchQueue.main.asyncAfter(deadline: .now() + 120) { self.finish() }
    } else {
      finish()
    }
  }

  func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    if manager.authorizationStatus != .notDetermined { finish() }
  }

  func finish() {
    if let path = ProcessInfo.processInfo.environment["WIFI_NAME_ANSWER"] {
      try? answer(manager).write(to: URL(fileURLWithPath: path))
    }
    exit(0)
  }
}

if CommandLine.arguments.dropFirst().first == "request" {
  let app = NSApplication.shared
  let asker = Asker()
  app.delegate = asker
  app.run()
} else {
  FileHandle.standardOutput.write(answer(CLLocationManager()))
}
