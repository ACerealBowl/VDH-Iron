import SwiftUI

/// Menu bar app (no Dock icon). Safari's extension launches it on demand; it stays running to finish jobs.
@main
struct VDHApp: App {
    @StateObject private var manager = DownloadManager()

    init() {
        // Two copies running at once (for example one from Xcode and one from Applications) would fight
        // over the same inbox. Give an exiting copy up to 2 seconds to disappear, then step aside.
        var waited = 0
        while !Self.otherInstances().isEmpty && waited < 20 { Thread.sleep(forTimeInterval: 0.1); waited += 1 }
        if !Self.otherInstances().isEmpty { exit(0) }
        Notifier.shared.setUp()
    }

    private static func otherInstances() -> [NSRunningApplication] {
        guard let id = Bundle.main.bundleIdentifier else { return [] }
        let me = ProcessInfo.processInfo.processIdentifier
        return NSRunningApplication.runningApplications(withBundleIdentifier: id)
            .filter { $0.processIdentifier != me && !$0.isTerminated }
    }

    var body: some Scene {
        MenuBarExtra("VDH Iron",
                     systemImage: manager.activeCount > 0 ? "arrow.down.circle.fill" : "arrow.down.circle") {
            ContentView().environmentObject(manager)
        }
        .menuBarExtraStyle(.window)
    }
}
