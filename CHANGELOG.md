# Changelog

All notable changes to VDH Iron (Safari extension **VideoDownloadHelper Iron** and the Mac app **VDH Iron**).
Format follows [Keep a Changelog](https://keepachangelog.com/). Add release dates when you tag each version.

## [1.4] - Iron

### Added
- **Thumbnails.** One preview image per page, taken from the video's `poster`, otherwise a captured frame (240 px wide JPEG, black frames skipped), otherwise the page's `og:image` / `twitter:image`. Shown on available downloads and on the download list; remembered for the last 30 jobs.
- **Settings panel** in the popup (button between Pause detection and Quit Mac app) with three switches: Show thumbnails, Collapse Available Downloads when a download starts, Notify me when a download finishes. Stored in `storage.local`.
- **Available Downloads** is now a collapsible section with a count badge.
- **Finish notifications.** The Mac app posts a macOS banner with sound when a download finishes or fails. Clicking it shows the file in Finder. Controlled per job by the notification switch.
- **Created-at timestamp** on every job, so the download list keeps a stable order.

### Changed
- **Renamed.** The Mac app is now **VDH Iron** (`VDH Iron.app`, menu bar title, display name). The Safari extension is now **VideoDownloadHelper Iron** (manifest name, popup title, toolbar tooltip, appex display name). Bundle identifiers did not change.
- The menu bar popover heading now reads "VDH App Helper".
- The popup layout now has a fixed header and footer, and only the middle section scrolls.
- The status pill reads "Mac app not running" (was "Starting Mac app") when the app is not running.
- README rewritten: explains that VDH stands for Video DownloadHelper and that VDH Iron is an independent, open source spiritual successor to the Chrome extension.

### Fixed
- **Painful scrolling in the popup.** The download list was rebuilt every 0.9 s, which interrupted scrolling. Rows are now updated in place, and the Available Downloads list only redraws when its contents change.
- **App starting and stopping repeatedly.** Three safeguards: a second copy of the app exits and leaves the first one running; the extension relaunches the app at most once every 6 seconds; a Quit command older than 10 seconds is ignored.

## [1.3]

### Added
- **Pause detection** button in the popup. Stops new videos from being picked up; the list is dimmed while paused. The state survives Safari restarts.
- **Quit Mac app** button in the popup. Does nothing while a download is running or queued, so it cannot kill a job.
- `quit` command in the native handler, which never launches the app just to quit it.

## [1.2]

### Added
- **Remove (×) button** on every finished, failed or cancelled entry, in both the popup and the menu bar app. Removes the entry only; the downloaded file stays in Downloads.
- **Clear finished** link in the popup's Downloads heading (the menu bar app already had one).
- `remove` command in the native handler and the Mac app.

### Fixed
- Removed entries no longer flash back in the popup before the Mac app deletes their state file.

## [1.1] - Local build

### Added
- **App icon** asset catalog (16 to 512 px, 1x and 2x) with a default teal icon.

### Changed
- **No App Group and no paid team required.** The extension and the Mac app now share `~/Library/Application Support/VideoDownloadHelper/` (`inbox/` and `status/`). The sandboxed extension gets a `temporary-exception.files.home-relative-path.read-write` entitlement for that folder only. The Mac app runs unsandboxed.
- **ffmpeg bundling.** The build script now copies `Helpers/ffmpeg` into the app and ad-hoc signs it, instead of relying on the resources phase.
- `project.yml` generates both Info.plists and the extension entitlements, so the Safari extension carries a valid `NSExtension` section.

### Fixed
- The shared folder helper returns an error when the folder cannot be created, so the popup shows "App Group container unavailable" style errors instead of a raw file error.

## [1.0] - First build

### Added
- Manifest V3 Safari Web Extension with a `webRequest` listener and a content script that detect direct video files (`.mp4`, `.m4v`, `.webm`, `.mov`) and streaming playlists (`.m3u8` HLS, `.mpd` DASH).
- Segment, init-file and duplicate filtering; ad filtering; live count on the toolbar icon.
- HLS master playlist and DASH manifest parsing into de-duplicated quality options.
- Popup with format badges, duration, size, quality picker and a Download button.
- Native companion Mac app (SwiftUI menu bar app) that runs a bundled ffmpeg with `-c copy`, merges separate audio and video, decrypts standard AES-128 HLS, and saves to Downloads.
- Live progress, speed, cancel and "Show in Finder" in the popup.
- Detection of DRM-protected and live streams, with the download button disabled.
