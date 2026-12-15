import Foundation

/// Folders shared by the Mac app and the Safari extension handler.
/// The sandboxed extension reports a fake home directory, so ask the system for the real one.
/// The extension's entitlements grant it access to exactly this folder.
enum Shared {
    static var realHome: URL {
        if let pw = getpwuid(getuid()), let dir = pw.pointee.pw_dir {
            return URL(fileURLWithPath: String(cString: dir))
        }
        return FileManager.default.homeDirectoryForCurrentUser
    }

    static func directory(_ name: String) -> URL? {
        let dir = realHome.appendingPathComponent("Library/Application Support/VideoDownloadHelper/\(name)", isDirectory: true)
        do { try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true) }
        catch { return nil }
        return dir
    }

    /// Commands from the extension handler to the app (one JSON file each).
    static var inbox: URL? { directory("inbox") }
    /// Job state written by the app, read by the extension handler (one JSON file per job).
    static var status: URL? { directory("status") }
}
