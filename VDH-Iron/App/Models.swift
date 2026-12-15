import Foundation

/// A download request as sent by the extension popup.
struct JobRequest: Codable {
    var id: String
    var kind: String                 // "hls" | "dash" | "file"
    var url: String
    var audioUrl: String?            // separate HLS audio rendition
    var videoIndex: Int?             // DASH: Nth video representation
    var audioIndex: Int?             // DASH: Nth audio representation
    var title: String
    var quality: String?
    var filename: String
    var referer: String?
    var origin: String?
    var userAgent: String?
    var cookies: [String]?           // Set-Cookie style lines for ffmpeg's -cookies
    var notify: Bool?                // show a notification when the job finishes
}

struct Command: Codable {
    var cmd: String                  // enqueue | cancel | reveal | remove | clear | quit
    var job: JobRequest?
    var id: String?
    var ts: Double?                  // send time; stale "quit" commands are ignored
}

/// What the popup sees. Cookies and headers never appear here.
struct JobStatus: Codable, Identifiable, Equatable {
    var id: String
    var title: String
    var filename: String
    var state: String                // queued | running | done | failed | cancelled
    var progress: Double?
    var speed: String?
    var path: String?
    var error: String?
    var updatedAt: Double
    var createdAt: Double?
}
