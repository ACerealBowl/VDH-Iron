# Features

Everything below describes what the current build (1.4) does.

## Detection (Safari extension)

- **Formats detected:** `.m3u8` (HLS), `.mpd` (DASH), and direct `.mp4`, `.m4v`, `.webm`, `.mov` files. Responses with HLS, DASH or video content types are also caught when the URL has no extension.
- **Three detection sources:** `webRequest` (`onBeforeRequest` and `onHeadersReceived`, read-only), `<video>` and `<source>` elements, and the page's own Resource Timing entries. The content script runs in all frames, including embedded players.
- **Ignored on purpose:** media segments (`.ts`, `.m4s`, `.m4f`, `.aac`, `.cmfv`, `.cmfa`), subtitles, keys, images, scripts, and MP4 init segments.
- **De-duplication:** streams are identified by origin and path with rotating parameters removed (`token`, `expires`, `sig`, `signature`, `hdnts`, `policy`, `x-amz-*`, byte-range parameters, and similar). Media playlists that belong to a parsed master playlist are folded into it, even if they were seen first.
- **Ad and fragment filtering:** hidden by default if the host or path looks like an ad service (doubleclick, imasdk, freewheel, VAST paths, and others), the file is under 300 KB, or the stream is shorter than 30 seconds. A "Show N filtered" link brings them back.
- **Per-tab state:** kept in `storage.session` (falls back to `storage.local`) because Safari unloads the background script when idle. Cleared on a new main-frame navigation and when the tab closes.
- **Toolbar badge:** teal count of the unfiltered items on the current tab.
- **Pause detection:** stops new items from being added. Persists across Safari restarts.

## Stream parsing

- **HLS master playlists:** one entry per resolution and frame-rate class (30 or 60), preferring H.264 (`avc1`) and then the highest bandwidth. Labels such as `1080p` or `720p60`; if there is no resolution, a bitrate label such as `2.4 Mbps`. I-frame-only playlists are ignored.
- **Separate HLS audio:** the default audio rendition (or the first one) is attached to each variant and merged during download.
- **A media playlist is peeked at** to read total duration, whether it is live (no `#EXT-X-ENDLIST`), and its key type.
- **DASH:** reads the first Period only. Video and audio representations are numbered in document order, matching ffmpeg's `-map 0:v:N` and `0:a:N`. The highest-bitrate audio in the first audio language is chosen.
- **Manifest fetch:** 12-second timeout, 4 MB limit. If it cannot be read, the item is still offered with "Best available".

## Popup

- **Available Downloads:** collapsible section with a count badge. Each card shows the page title, host, duration, size, a format badge (HLS, DASH, MP4, WEBM), a quality dropdown and a Download button.
- **Button states:** Download, Sending, Queued, Failed; "DRM protected" and "Live stream" are disabled.
- **Downloads list:** progress bar, percentage, speed, Cancel while active, Show in Finder when done, × to remove, Clear finished. Newest first, up to 8 shown, updated in place.
- **Status pill:** "Mac app ready", "Mac app not running" or "Mac app not reachable".
- **Footer buttons:** Pause detection, Settings, Quit Mac app.
- **Settings panel:** Show thumbnails, Collapse Available Downloads when a download starts, Notify me when a download finishes.
- **Thumbnails:** one per page. Priority: video poster, captured frame (up to two attempts, 1.5 s and 5 s after playback starts, black frames skipped), then `og:image` / `twitter:image`. Images that fail to load are hidden.
- **Layout:** fixed header and footer, scrolling middle, light and dark mode, reduced-motion support.
- **Polling:** items refresh every 2 s, download status every 0.9 s, and the view only redraws when something changed.

## Download (Mac app, "VDH Iron")

- **Menu bar app** with no Dock icon. Safari launches it when needed. Icon fills in while downloads are active.
- **Queue:** two downloads at once, the rest wait in order.
- **ffmpeg, with no re-encoding:** `-c copy`, `-movflags +faststart` for MP4, subtitles and data streams dropped. AES-128 HLS keys are decrypted. HLS with a separate audio track becomes two inputs merged into one file; DASH selects the chosen video and audio representations.
- **Request headers:** `Referer`, `Origin`, `User-Agent` and cookies are applied to playlists, segments and key requests. Cookies are passed as domain-aware cookie lines, so they are only sent to matching hosts.
- **Network behavior:** automatic reconnect with up to 5 s delay; protocol whitelist limited to `http`, `https`, `tcp`, `tls`, `crypto` and `data`, so a hostile playlist cannot point ffmpeg at local files.
- **Output:** written to the temp folder first, then moved to `~/Downloads` as `Title [1080p].mp4`, with `(2)`, `(3)` added if the name exists. `.webm` direct files stay `.webm`. File names are sanitized.
- **Progress:** percentage from ffmpeg's `-progress` output against the stream duration, plus speed. Shows "Downloading" without a percentage if the duration is unknown.
- **Notifications:** a macOS banner and sound on completion or failure; clicking it reveals the file. Not sent for cancellations or when the switch is off.
- **History:** the last 30 jobs are kept between launches. A job that was running when the app quit is marked failed.
- **Menu bar window:** per-row Cancel, Show in Finder and ×, Clear finished, Safari extension settings, Quit.
- **Safeguards:** commands are validated (http and https URLs only, known job kinds, sanitized ids and names); a second copy of the app exits; Quit is refused while downloading; command files are deleted once read, which also removes cookies from disk.

## Safari and Mac integration

- **Native messaging:** `sendNativeMessage` to the extension's own handler. The handler writes commands into `~/Library/Application Support/VideoDownloadHelper/inbox` and reads job state from `status`.
- **Commands:** `enqueue`, `cancel`, `reveal`, `remove`, `clear`, `quit`, `status`, `ping`.
- **Relaunch:** the handler starts the Mac app if commands are waiting and it is not running, at most once every 6 seconds.
- **Signing:** Apple Development (personal team) or ad-hoc; no App Group and no paid developer account. The extension is sandboxed with access to that single folder.

## Known limits

- **DRM** (SAMPLE-AES, FairPlay, Widevine, PlayReady, DASH content protection) is detected and blocked.
- **Live streams** are detected and not downloaded.
- **Pages that build video from `blob:` URLs** without exposing a playlist or file URL have nothing to detect. This includes YouTube.
- **Single-page sites** that change video without navigating keep earlier items until the tab reloads.
- **DASH** relies on ffmpeg skipping representations it was not told to map.
- **Thumbnails** cannot be captured from cross-origin videos, so some pages fall back to the page's preview image or show none.
