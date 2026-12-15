import Foundation

/// Runs the bundled ffmpeg for one job: fetch, decrypt AES-128 HLS, merge separate audio and video
/// with `-c copy` (no re-encoding), and report progress parsed from `-progress pipe:1`.
final class FFmpegRunner: @unchecked Sendable {

    enum RunError: LocalizedError {
        case missingBinary, cancelled, failed(String)
        var errorDescription: String? {
            switch self {
            case .missingBinary: return "ffmpeg is not bundled with the app."
            case .cancelled: return "Cancelled"
            case .failed(let message): return message
            }
        }
    }

    private let lock = NSLock()
    private var process: Process?
    private var cancelled = false

    func cancel() {
        lock.lock(); cancelled = true; let p = process; lock.unlock()
        p?.terminate()
    }

    /// Mutable parse state shared by the two pipe handlers.
    private final class Box: @unchecked Sendable {
        let lock = NSLock()
        var outBuf = Data(), errBuf = Data()
        var duration = 0.0, seconds = 0.0
        var speed: String?
        var tail: [String] = []

        func ingestStderr(_ lines: [String]) {
            for line in lines where !line.trimmingCharacters(in: .whitespaces).isEmpty {
                if let d = FFmpegRunner.parseDuration(line) { duration = max(duration, d) }
                tail.append(line)
                if tail.count > 12 { tail.removeFirst() }
            }
        }

        func summary() -> String {
            let keys = ["error", "server returned", "invalid", "no such", "failed", "not found", "forbidden", "denied"]
            if let hit = tail.last(where: { l in keys.contains { l.lowercased().contains($0) } }) { return hit }
            return tail.last ?? "ffmpeg exited with an error."
        }
    }

    func run(_ r: JobRequest, onProgress: @escaping @Sendable (Double?, String?) -> Void) async throws -> URL {
        guard let bin = Bundle.main.url(forResource: "ffmpeg", withExtension: nil) else { throw RunError.missingBinary }
        let isWebM = (r.filename as NSString).pathExtension.lowercased() == "webm"
        let out = FileManager.default.temporaryDirectory.appendingPathComponent("\(r.id).\(isWebM ? "webm" : "mp4")")
        try? FileManager.default.removeItem(at: out)

        let p = Process()
        p.executableURL = bin
        p.arguments = Self.arguments(for: r, output: out, isWebM: isWebM)
        p.standardInput = FileHandle.nullDevice
        let outPipe = Pipe(), errPipe = Pipe()
        p.standardOutput = outPipe
        p.standardError = errPipe
        let box = Box()

        outPipe.fileHandleForReading.readabilityHandler = { h in
            let data = h.availableData
            if data.isEmpty { h.readabilityHandler = nil; return }
            box.lock.lock(); box.outBuf.append(data); let lines = Self.drainLines(&box.outBuf); box.lock.unlock()
            for line in lines {
                let kv = line.split(separator: "=", maxSplits: 1).map(String.init)
                guard kv.count == 2 else { continue }
                switch kv[0] {
                case "out_time_us", "out_time_ms":                  // both are microseconds in practice
                    if let v = Double(kv[1]) { box.lock.lock(); box.seconds = v / 1_000_000; box.lock.unlock() }
                case "speed":
                    box.lock.lock(); box.speed = kv[1].trimmingCharacters(in: .whitespaces); box.lock.unlock()
                case "progress":
                    box.lock.lock(); let s = box.seconds, total = box.duration, sp = box.speed; box.lock.unlock()
                    onProgress(total > 0 ? min(0.99, s / total) : nil, sp == "N/A" ? nil : sp)
                default: break
                }
            }
        }
        errPipe.fileHandleForReading.readabilityHandler = { h in
            let data = h.availableData
            if data.isEmpty { h.readabilityHandler = nil; return }
            box.lock.lock(); box.errBuf.append(data); box.ingestStderr(Self.drainLines(&box.errBuf)); box.lock.unlock()
        }

        return try await withCheckedThrowingContinuation { (cont: CheckedContinuation<URL, Error>) in
            p.terminationHandler = { [self] proc in
                outPipe.fileHandleForReading.readabilityHandler = nil
                errPipe.fileHandleForReading.readabilityHandler = nil
                if let rest = try? errPipe.fileHandleForReading.readToEnd() {
                    box.lock.lock(); box.errBuf.append(rest); box.errBuf.append(0x0A)
                    box.ingestStderr(Self.drainLines(&box.errBuf)); box.lock.unlock()
                }
                lock.lock(); let wasCancelled = cancelled; lock.unlock()
                if wasCancelled {
                    try? FileManager.default.removeItem(at: out)
                    cont.resume(throwing: RunError.cancelled)
                } else if proc.terminationStatus == 0 {
                    cont.resume(returning: out)
                } else {
                    try? FileManager.default.removeItem(at: out)
                    box.lock.lock(); let message = box.summary(); box.lock.unlock()
                    cont.resume(throwing: RunError.failed(message))
                }
            }
            lock.lock(); process = p; let early = cancelled; lock.unlock()
            if early { cont.resume(throwing: RunError.cancelled); return }
            do { try p.run() } catch { cont.resume(throwing: error) }
        }
    }

    // MARK: Arguments

    static func arguments(for r: JobRequest, output: URL, isWebM: Bool) -> [String] {
        var args = ["-hide_banner", "-nostdin", "-y", "-loglevel", "info", "-nostats",
                    "-progress", "pipe:1", "-stats_period", "0.5"]

        // Input options, repeated before every -i. The protocol whitelist stops a hostile playlist from
        // pointing ffmpeg at local files.
        var input = ["-protocol_whitelist", "http,https,tcp,tls,crypto,data",
                     "-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5"]
        if let ua = r.userAgent, !ua.isEmpty { input += ["-user_agent", ua] }
        if let ref = r.referer, !ref.isEmpty { input += ["-referer", ref] }
        if let origin = r.origin, !origin.isEmpty { input += ["-headers", "Origin: \(origin)\r\n"] }
        if let cookies = r.cookies, !cookies.isEmpty { input += ["-cookies", cookies.joined(separator: "\n")] }
        if r.kind == "hls" { input += ["-allowed_extensions", "ALL"] }

        var maps: [String] = []
        args += input + ["-i", r.url]
        switch r.kind {
        case "hls":
            if let audio = r.audioUrl {                          // separate audio rendition: second input
                args += input + ["-i", audio]
                maps = ["-map", "0:v:0", "-map", "1:a:0"]
            }
        case "dash":
            if let v = r.videoIndex { maps += ["-map", "0:v:\(v)"] }
            if let a = r.audioIndex { maps += ["-map", "0:a:\(a)?"] }
        default: break
        }

        args += maps + ["-sn", "-dn", "-c", "copy"]
        if !isWebM { args += ["-movflags", "+faststart"] }
        args.append(output.path)
        return args
    }

    // MARK: Parsing helpers

    static func drainLines(_ buf: inout Data) -> [String] {
        var lines: [String] = []
        while let i = buf.firstIndex(where: { $0 == 0x0A || $0 == 0x0D }) {
            lines.append(String(decoding: buf[buf.startIndex..<i], as: UTF8.self))
            buf = Data(buf[buf.index(after: i)...])
        }
        return lines
    }

    static func parseDuration(_ line: String) -> Double? {
        guard let re = try? NSRegularExpression(pattern: #"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)"#),
              let m = re.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)), m.numberOfRanges == 4 else { return nil }
        func num(_ i: Int) -> Double { Double((line as NSString).substring(with: m.range(at: i))) ?? 0 }
        return num(1) * 3600 + num(2) * 60 + num(3)
    }
}
