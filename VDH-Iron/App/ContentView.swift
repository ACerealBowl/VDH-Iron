import SwiftUI
import SafariServices

struct ContentView: View {
    @EnvironmentObject var manager: DownloadManager

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("VDH App Helper").font(.headline)

            if manager.jobs.isEmpty {
                Text("Nothing yet. Open a page with video in Safari and use the toolbar button.")
                    .font(.callout).foregroundStyle(.secondary)
            } else {
                ScrollView {
                    VStack(spacing: 8) { ForEach(manager.jobs) { JobRow(job: $0) } }
                }
                .frame(maxHeight: 320)
            }

            Divider()
            HStack {
                Button("Safari extension settings") { openExtensionSettings() }
                Spacer()
                Button("Clear finished") { manager.clearFinished() }.disabled(!manager.hasFinished)
                Button("Quit") { NSApp.terminate(nil) }
            }
            .buttonStyle(.link)
        }
        .padding(12)
        .frame(width: 340)
    }

    private func openExtensionSettings() {
        let id = (Bundle.main.bundleIdentifier ?? "") + ".Extension"
        SFSafariApplication.showPreferencesForExtension(withIdentifier: id) { _ in }
    }
}

struct JobRow: View {
    @EnvironmentObject var manager: DownloadManager
    let job: JobStatus

    private var active: Bool { job.state == "running" || job.state == "queued" }

    private var label: String {
        switch job.state {
        case "queued": return "Waiting"
        case "running":
            guard let p = job.progress else { return "Downloading" }
            return "\(Int(p * 100))%" + (job.speed.map { " at \($0)" } ?? "")
        case "done": return "Saved to Downloads"
        case "cancelled": return "Cancelled"
        default: return job.error ?? "Failed"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(job.filename).lineLimit(1).truncationMode(.middle)
                Spacer()
                if active {
                    Button { manager.cancel(job.id) } label: { Image(systemName: "xmark.circle") }
                        .buttonStyle(.borderless).help("Cancel")
                } else {
                    if job.state == "done" {
                        Button { manager.reveal(job.id) } label: { Image(systemName: "magnifyingglass.circle") }
                            .buttonStyle(.borderless).help("Show in Finder")
                    }
                    Button { manager.remove(job.id) } label: { Image(systemName: "xmark") }
                        .buttonStyle(.borderless).help("Remove from list")
                }
            }
            if active { ProgressView(value: job.progress) }
            Text(label).font(.caption)
                .foregroundStyle(job.state == "failed" ? Color.red : Color.secondary)
                .lineLimit(2)
        }
        .padding(8)
        .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 8))
    }
}
