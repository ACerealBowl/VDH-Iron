import AppKit
import Foundation

/// Owns the job queue. Polls the App Group inbox for commands from the extension, runs up to two
/// ffmpeg jobs at a time, and mirrors every job's state to a JSON file the extension handler can read.
@MainActor
final class DownloadManager: ObservableObject {
    @Published private(set) var jobs: [JobStatus] = []
    private var requests: [String: JobRequest] = [:]
    private var runners: [String: FFmpegRunner] = [:]
    private var timer: Timer?
    private let maxConcurrent = 2

    var activeCount: Int { jobs.filter { $0.state == "running" || $0.state == "queued" }.count }
    var hasFinished: Bool { jobs.contains { $0.state != "running" && $0.state != "queued" } }

    init() {
        loadHistory()
        timer = Timer.scheduledTimer(withTimeInterval: 0.4, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.pollInbox() }
        }
    }

    // MARK: Inbox

    private func pollInbox() {
        guard let inbox = Shared.inbox else { return }
        let files = ((try? FileManager.default.contentsOfDirectory(at: inbox, includingPropertiesForKeys: nil)) ?? [])
            .filter { $0.pathExtension == "json" }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }
        for file in files {
            defer { try? FileManager.default.removeItem(at: file) }    // also removes cookies from disk
            guard let data = try? Data(contentsOf: file),
                  let command = try? JSONDecoder().decode(Command.self, from: data) else { continue }
            handle(command)
        }
    }

    private func handle(_ c: Command) {
        switch c.cmd {
        case "enqueue": if let job = c.job { enqueue(job) }
        case "cancel":  if let id = c.id { cancel(id) }
        case "reveal":  if let id = c.id { reveal(id) }
        case "remove":  if let id = c.id { remove(id) }
        case "clear":   clearFinished()
        case "quit":                                   // never while downloading, never from a stale command
            if activeCount == 0, Date().timeIntervalSince1970 - (c.ts ?? 0) < 10 { NSApp.terminate(nil) }
        default: break
        }
    }

    // MARK: Queue

    private func enqueue(_ incoming: JobRequest) {
        var r = incoming
        guard Self.isValid(r), !jobs.contains(where: { $0.id == r.id }) else { return }
        r.filename = Self.safeName(r.filename)
        requests[r.id] = r
        let status = JobStatus(id: r.id, title: r.title, filename: r.filename, state: "queued",
                               progress: nil, speed: nil, path: nil, error: nil,
                               updatedAt: Date().timeIntervalSince1970,
                               createdAt: Date().timeIntervalSince1970)
        jobs.insert(status, at: 0)
        persist(status)
        pump()
    }

    private func pump() {
        var slots = maxConcurrent - jobs.filter { $0.state == "running" }.count
        for job in jobs.reversed() where slots > 0 && job.state == "queued" {   // oldest first
            start(job.id)
            slots -= 1
        }
    }

    private func start(_ id: String) {
        guard let request = requests[id] else { return }
        update(id) { $0.state = "running"; $0.progress = nil }
        let runner = FFmpegRunner()
        runners[id] = runner
        Task {
            do {
                let temp = try await runner.run(request) { [weak self] progress, speed in
                    Task { @MainActor in self?.update(id) { $0.progress = progress ?? $0.progress; $0.speed = speed } }
                }
                let destination = try Self.moveToDownloads(temp, filename: request.filename)
                update(id) { $0.state = "done"; $0.progress = 1; $0.speed = nil; $0.path = destination.path }
                if request.notify != false {
                    Notifier.shared.post(title: "Download finished", body: destination.lastPathComponent, path: destination.path)
                }
            } catch FFmpegRunner.RunError.cancelled {
                update(id) { $0.state = "cancelled"; $0.speed = nil }
            } catch {
                update(id) { $0.state = "failed"; $0.speed = nil; $0.error = error.localizedDescription }
                if request.notify != false {
                    Notifier.shared.post(title: "Download failed", body: request.filename, path: nil)
                }
            }
            runners[id] = nil
            requests[id] = nil
            pump()
        }
    }

    func cancel(_ id: String) {
        if let runner = runners[id] {
            runner.cancel()
        } else if jobs.first(where: { $0.id == id })?.state == "queued" {
            requests[id] = nil
            update(id) { $0.state = "cancelled" }
        }
    }

    func reveal(_ id: String) {
        guard let path = jobs.first(where: { $0.id == id })?.path else { return }
        NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])
    }

    /// Removes one finished entry from the list. The downloaded file itself is left alone.
    func remove(_ id: String) {
        guard let job = jobs.first(where: { $0.id == id }), job.state != "running", job.state != "queued" else { return }
        removeFile(id)
        jobs.removeAll { $0.id == id }
    }

    func clearFinished() {
        for job in jobs where job.state != "running" && job.state != "queued" { removeFile(job.id) }
        jobs.removeAll { $0.state != "running" && $0.state != "queued" }
    }

    // MARK: State files

    private func update(_ id: String, _ change: (inout JobStatus) -> Void) {
        guard let i = jobs.firstIndex(where: { $0.id == id }) else { return }
        change(&jobs[i])
        jobs[i].updatedAt = Date().timeIntervalSince1970
        persist(jobs[i])
    }

    private func persist(_ job: JobStatus) {
        guard let dir = Shared.status, let data = try? JSONEncoder().encode(job) else { return }
        try? data.write(to: dir.appendingPathComponent("\(job.id).json"), options: .atomic)
    }

    private func removeFile(_ id: String) {
        guard let dir = Shared.status else { return }
        try? FileManager.default.removeItem(at: dir.appendingPathComponent("\(id).json"))
    }

    private func loadHistory() {
        guard let dir = Shared.status else { return }
        var loaded = ((try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? [])
            .filter { $0.pathExtension == "json" }
            .compactMap { try? Data(contentsOf: $0) }
            .compactMap { try? JSONDecoder().decode(JobStatus.self, from: $0) }
            .sorted { $0.updatedAt > $1.updatedAt }
        for old in loaded.dropFirst(30) { removeFile(old.id) }
        loaded = Array(loaded.prefix(30))
        for i in loaded.indices where loaded[i].state == "running" || loaded[i].state == "queued" {
            loaded[i].state = "failed"
            loaded[i].error = "Interrupted when the app quit."
            persist(loaded[i])
        }
        jobs = loaded
    }

    // MARK: Validation and files

    /// Input arrives from another process, so accept only what the app expects.
    static func isValid(_ r: JobRequest) -> Bool {
        func web(_ s: String?) -> Bool {
            guard let s, let scheme = URL(string: s)?.scheme?.lowercased() else { return false }
            return scheme == "http" || scheme == "https"
        }
        return r.id.range(of: "^[A-Za-z0-9-]{8,64}$", options: .regularExpression) != nil
            && ["hls", "dash", "file"].contains(r.kind)
            && web(r.url) && (r.audioUrl == nil || web(r.audioUrl))
    }

    static func safeName(_ raw: String) -> String {
        var name = raw.components(separatedBy: CharacterSet(charactersIn: "/\\:\0\n\r")).joined(separator: " ")
        name = name.trimmingCharacters(in: CharacterSet(charactersIn: ". ").union(.whitespacesAndNewlines))
        var ext = (name as NSString).pathExtension.lowercased()
        var base = (name as NSString).deletingPathExtension
        if ext != "mp4" && ext != "webm" { base = name; ext = "mp4" }
        if base.isEmpty { base = "video" }
        return String(base.prefix(140)) + "." + ext
    }

    static func moveToDownloads(_ temp: URL, filename: String) throws -> URL {
        let fm = FileManager.default
        let dir = try fm.url(for: .downloadsDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        let ext = (filename as NSString).pathExtension
        let base = (filename as NSString).deletingPathExtension
        var destination = dir.appendingPathComponent(filename)
        var n = 1
        while fm.fileExists(atPath: destination.path) {
            n += 1
            destination = dir.appendingPathComponent("\(base) (\(n)).\(ext)")
        }
        try fm.moveItem(at: temp, to: destination)
        return destination
    }
}
