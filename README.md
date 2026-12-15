# VDH Iron
![App Icon](VDH-Iron/App/Assets.xcassets/AppIcon.appiconset/icon_128x128.png)

**VDH** stands for **Video DownloadHelper**. VDH Iron is an open source, independent (totally vibe coded) spiritual successor to the Chrome extension of that name, built for Safari on macOS. It is not affiliated with the original project.

The Safari extension is called **VideoDownloadHelper Iron**. It detects videos and HLS/DASH streams, and the menu bar app **VDH Iron** downloads them with a bundled ffmpeg (`-c copy`, no re-encoding).

It is currently only built to run locally, as a public build would require an apple developer account (for managing sandbox downloads and app groups), which I am not paying for. However, you can still build it yourself:
## Build
1. Install Xcode and Homebrew 
2. brew install xcodegen
3. Put a static macOS ffmpeg at `Helpers/ffmpeg` (exactly that name), then `chmod +x Helpers/ffmpeg`. You can find one for macos at [this repository](https://github.com/eugeneware/ffmpeg-static/releases). Get `ffmpeg-darwin-arm64`. 
4. Log into your icloud account in Xcode In `project.yml`, set your own `DEVELOPMENT_TEAM` and bundle prefix. 
5. Run `xcodegen`, open `VideoDownloadHelper.xcodeproj`, and build it (Cmd+R).
6. Safari: Settings > Extensions, enable it and allow all websites.
7. Allow notifications for VDH Iron when macOS asks.
8. You can now quit Xcode and either keep running the extension from the Xcode build filepath or move the .app to your app library.
## How the pieces talk
Safari only delivers native messages to the extension's own handler (`SafariWebExtensionHandler`), so the extension uses `sendNativeMessage` and polls for progress. The handler drops commands into `~/Library/Application Support/VideoDownloadHelper/inbox` (the sandbox exception in `project.yml` allows exactly that folder), launches the app if needed, and reads job state back from `.../status`. Keep only one copy of the app on your Mac, because two copies share one inbox.

## Popup settings
Show thumbnails, collapse Available Downloads when a download starts, and notify when a download finishes. Thumbnails come from the video's poster image, a captured frame, or the page's preview image, and are small.

## Limits
DRM-protected streams are detected and blocked. Live streams are not downloaded. Pages that build video from `blob:` URLs without a manifest expose nothing to detect.
