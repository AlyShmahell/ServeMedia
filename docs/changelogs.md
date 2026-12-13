# Changelogs

## v0.5.0

- Home is three tabs, **Libraries**, **Continue**, **Latest**, and the choice is remembered for the session. The tab island sits the same distance under the top bar as the library search bar, matches one library card, and grows taller in proportion. In portrait it spans two cards.
- Scrolling Home or a library floats that bar over the posters. It docks again at the start and at the end of the scroll.
- The library grid is centered. Add library is a card in the grid. Jump buttons return to the start and back to the place you left.
- A library card opens an info dialog with the scan log and the progress bar. A finished scan keeps one line per stage. A failure appends the error. Home shows the latest scan for each library.
- Poster cards use a glass slab and a rim. A title that does not fit scrolls. Library collages use four poster strips, and a year sits in the library title.
- The library count, search, and sort sit in a notch on the poster card.
- The scan-mode label sits beside its menu. **Settings → General → Libraries** stores a default scan mode, and Add library and Scan library open on it. The default is Changes.
- A changes scan reports an **import** stage while it records the tree and adopts sidecars.
- The glibc builder is Debian Trixie. Musl ffmpeg and the musl binary build in one Alpine 3.23 image. The container image is Alpine 3.23 and copies that binary, the vendor tree, and the musl ffmpeg pair.
- The AppImage toolchain is baked into the glibc builder: quick-sharun, sharun 3.12.0, and appimagetool-full 0.7.1 with uruntime v0.8.5.
- The separate MatchMedia Flatpak pin is gone. MatchMedia stays pinned with the other Go modules.

## v0.2.5

- Subtitle tracks stay visible on first play. WebVTT conversion is one shared ffmpeg run per file, and the player no longer tears the track down while that request is still in flight. Fixes #3.
- Recently added titles open the file or its folder. A file that sits in the library root no longer opens `/libraries/1`.
- Episode titles keep a trailing parenthesis unless it is a resolution, codec, or bit depth.
- **Settings has a Networks tab. Save and Reset rebind the listen address immediately.**
- The window remembers unmaximized, maximized, or **big picture**, and opens that way next time. The title-bar button maximizes at 700×1120. Leaving big picture restores the previous size. Links that leave the app open in the system browser.
- Title, plot, and poster edits share one dialog. Breadcrumbs scroll as a ticker.
- Changes scans write sidecars through MatchMedia 0.2.5, one folded show at a time, and keep a partial show NFO. A show is complete only when every season has its NFO and poster. Season NFOs include a premiere date. Seasons and episodes sort by title, premiere, date added, or episode number.
- Home packs posters into square columns. Scroll position survives navigation. Posters enlarge on hover and open in a lightbox.
- A container image is published as `ghcr.io/alyshmahell/servemedia`. It uses the host home, the four default library roots, and a watchdog timeout of 0. The documented run command starts it detached as `servemedia`.
- Flatpak metadata lists the GitHub page and the donation link, and declares gamepad, touch, and a 360px minimum display.

## v0.2.4

### Desktop and server
- **Flatpak, AppImage**, and the desktop entry open a `WebKit` window with `--webkit` on loopback and a free port.
- The window uses WebKitGTK 6.0 with GTK 4 when that library is installed, and WebKitGTK 4.1 with GTK 3 otherwise, with a dark header bar.
- If the window cannot be created, the system browser opens and the server keeps running.
- `--webkit` signs in as a built-in admin called **overlord**. That account is hidden from Settings → Accounts, it skips setup and signin, and its window has no sign-out.
- A server start without `--webkit` still creates the admin on the first visit.
- `--host` and `--port` choose the listen address. The default is every interface on port `7676`. A busy default port picks another port. An explicit port that cannot bind exits. `--webkit` ignores both flags.
- Starting ServeMedia again opens the app that is already running.

### Libraries and scan
- Libraries browse as a folder tree, with search, folder title, synopsis, and fact chips from the local `NFO`.
- Files in the tree play on their own. Browser-friendly files play directly. Other files transcode to **HLS**, on the GPU when the driver check succeeds.
- Adding or scanning a library offers **Rescan, Changes, and Missing**. A single title can still scan local `NFO` and posters, match with MatchMedia, or dissociate.
- Scans keep `NFO` and artwork beside the media. Changes leaves existing metadata in place. Rescan overwrites it.
- A manual folder can take its identity and poster from a matched child.
- A title that moved is reattached when the old path is gone and the new path is unique.
- Library cards refresh scan progress in place.

### MatchMedia and settings
- MatchMedia runs inside the ServeMedia process (module v0.2.0). Its config is the embedded default plus an optional overlay of only the keys that differ.
- Saving MatchMedia settings keeps provider API keys the editor left blank.
- Settings, About, and Support open from the top bar. Settings holds General, FFmpeg, MatchMedia, Webhooks, Backup, and Accounts.
- Confirmations use an in-app dialog.
- Show an error when a title match fails.
- Show a notice when Settings saves.

### Packages
- Releases are split by `libc`: `servemedia-linux-amd64-glibc` and `servemedia-linux-amd64-musl` tarballs and **AppImages**.
- Each archive ships the `ffmpeg` pair for that `libc`. ServeMedia selects the pair that matches the host `libva`.
- Flatpak is the Flathub app, on the **GNOME 51 `runtime`**, with `ffmpeg` and `WebKit` from the runtime.


### Flatpak
- Fixed the webkit Flatpak ID
- Change the logo, the icon, the Flatpak colors, and the screenshots.
- Set the description to "Personal media center and home theater".


### FFMPEG
- bumped ffmpeg to 9.0.2 and the rest of the codecs to the latest that are supported


### Misc. Bugfixes
- Fixed NFO sync issues
- Fixed a bug where the Continue card showed the filename when the NFO title was available.
- added togglable playback heights tag/chip input to Settings → FFMPEG, some remain default and non-deletable, then forced playback to transcode a file to the highest selected height when no selection is made by the user or when the available heights change in the settings.
- Playback now starts a new HLS job when the CRF, the segment length, or the hardware acceleration changes.
- Playback now moves the subtitle cues when HLS playback starts in the middle of the file.
- Fixed responsive/mobile UI

## v0.1.0

### Added
- Inline edit for title and plot on movies, shows, seasons, and episodes (writes store + beside-media NFO)
- Poster/still dialog: preview, Upload, Discard, Remove, Save — nothing is written until Save
- ffmpeg still extraction after scan when a movie/episode still has no art
- Settings → Engines: MatchMedia keys, overlay YAML, Restore default, Restart; ffmpeg/VAAPI status
- Support page (top-bar heart): Ko-fi, GitHub Sponsors, star, contributors
- Empty match picker can open Scan for that title

### Changed
- Ships MatchMedia 0.1.0
- Local / Rescan / Changes all go through MatchMedia; options are disabled if it is down (no walker fallback)
- Provider keys and MatchMedia YAML moved off Integrations (that page is webhooks only)
- Nested movie in a show folder writes `{base}-poster` / `{base}.nfo`, not bare `poster.jpg`
- Install docs: AppImage, Flatpak, and tarball — no `install.sh`
- Go tree is `src/` (`github.com/alyshmahell/servemedia/src`)

### Fixed
- Nested movie stills no longer overwrite a show’s existing `poster.jpg`

### Removed
- `install.sh`
