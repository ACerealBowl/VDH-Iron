import AppKit
import SafariServices

/// Receives every `runtime.sendNativeMessage` call from the extension.
/// This process is a short-lived, sandboxed app extension: it cannot run ffmpeg or hold a connection,
/// so it forwards commands to the Mac app through the App Group inbox and answers `status` from the
/// job files the app writes.
final class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {

    func beginRequest(with context: NSExtensionContext) {
        let item = context.inputItems.first as? NSExtensionItem
        let message = item?.userInfo?[SFExtensionMessageKey] as? [String: Any] ?? [:]
        let response = NSExtensionItem()
        response.userInfo = [SFExtensionMessageKey: handle(message)]
        context.completeRequest(returningItems: [response], completionHandler: nil)
    }

    private func handle(_ m: [String: Any]) -> [String: Any] {
        guard let inbox = Shared.inbox, let status = Shared.status else {
            return ["ok": false, "error": "App Group container unavailable. Check signing and the App Group entitlement."]
        }
        switch m["cmd"] as? String {
        case "ping":
            return ["ok": true, "appRunning": hostIsRunning]

        case "enqueue", "cancel", "reveal", "clear", "remove":
            guard JSONSerialization.isValidJSONObject(m),
                  let data = try? JSONSerialization.data(withJSONObject: m) else {
                return ["ok": false, "error": "Malformed message"]
            }
            let name = String(format: "%.6f", Date().timeIntervalSince1970) + "-" + UUID().uuidString + ".json"
            do { try data.write(to: inbox.appendingPathComponent(name), options: .atomic) }
            catch { return ["ok": false, "error": error.localizedDescription] }
            launchHostIfNeeded()
            return ["ok": true]

        case "quit":
            // Only meaningful while the app is running; never launch it just to quit it.
            guard hostIsRunning else { return ["ok": true] }
            let file = inbox.appendingPathComponent(String(format: "%.6f", Date().timeIntervalSince1970) + "-quit.json")
            let body: [String: Any] = ["cmd": "quit", "ts": Date().timeIntervalSince1970]
            try? JSONSerialization.data(withJSONObject: body).write(to: file, options: .atomic)
            return ["ok": true]

        case "status":
            let pending = ((try? FileManager.default.contentsOfDirectory(at: inbox, includingPropertiesForKeys: nil)) ?? [])
                .contains { $0.pathExtension == "json" }
            if pending { launchHostIfNeeded() }          // app quit while commands were waiting
            let files = (try? FileManager.default.contentsOfDirectory(at: status, includingPropertiesForKeys: nil)) ?? []
            let jobs = files.filter { $0.pathExtension == "json" }
                .compactMap { try? Data(contentsOf: $0) }
                .compactMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
                .sorted { ($0["updatedAt"] as? Double ?? 0) > ($1["updatedAt"] as? Double ?? 0) }
            return ["ok": true, "appRunning": hostIsRunning, "jobs": jobs]

        default:
            return ["ok": false, "error": "Unknown command"]
        }
    }

    // MARK: Host app

    private var hostBundleID: String {
        var id = Bundle.main.bundleIdentifier ?? ""
        if let dot = id.range(of: ".", options: .backwards) { id.removeSubrange(dot.lowerBound...) }   // drop ".Extension"
        return id
    }

    private var hostIsRunning: Bool {
        !NSRunningApplication.runningApplications(withBundleIdentifier: hostBundleID).isEmpty
    }

    private func launchHostIfNeeded() {
        guard !hostIsRunning else { return }
        // The popup polls status every second. Never relaunch more than once per 6 seconds, so a
        // crashing or slow-starting app cannot be launched in a loop.
        let stamp = Shared.realHome.appendingPathComponent("Library/Application Support/VideoDownloadHelper/last-launch")
        let now = Date().timeIntervalSince1970
        if let text = try? String(contentsOf: stamp, encoding: .utf8), let last = Double(text), now - last < 6 { return }
        try? String(now).write(to: stamp, atomically: true, encoding: .utf8)
        // <Host>.app/Contents/PlugIns/<Extension>.appex  ->  <Host>.app
        let appURL = Bundle.main.bundleURL
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let config = NSWorkspace.OpenConfiguration()
        config.activates = false
        config.addsToRecentItems = false
        NSWorkspace.shared.openApplication(at: appURL, configuration: config) { _, _ in }
    }
}
