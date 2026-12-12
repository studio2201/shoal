# AGENTS.md — Shoal Architectural Invariants & Engineering Standards

## 1. Global Engineering Philosophy

Shoal (`shoal@studio2201.github.io`) is built on four uncompromising engineering pillars:

1. **Linus Torvalds' "Good Taste"**: Eliminate special-case branching through clean data representation (immutable frozen enums, unified StatusNotifierItem / Ayatana service address parsing, and pure icon-style evaluators).
2. **UNIX Philosophy**: Each module ("page") does one thing well, composes cleanly via explicit ES2022 imports, and avoids hidden global state.
3. **NASA JPL Power-of-10 Safety Rules**:
   - All D-Bus service scans (`watcher_bus.js`) and DBusMenu recursive tree builders (`menu_builder.js`) enforce explicit upper iteration bounds (`MAX_SCAN_NAMES = 256`, `MAX_MENU_ITEMS = 96`).
   - Zero dynamic code evaluation (`eval`, `Function`) and zero external subprocesses (`Gio.Subprocess`, `GLib.spawn_*`) in the compositor.
   - All `GLib.timeout_add` sources are deterministically named via `GLib.Source.set_name_by_id` and removed on teardown.
4. **OWASP Zero-Trust & Multi-Distro Security**:
   - **Zero shell subprocesses** or `systemctl`/`pkexec` calls; integrates natively with `systemd-logind` lock/suspend via `"session-modes": ["user"]` and cancellable `Gio.DBus.session` calls across Fedora, Debian, Ubuntu, Arch, openSUSE, and NixOS.
   - All ARGB32 pixmap byte buffers are length-bounded and validated before rendering.

---

## 2. The Page Rule & Directory Density (Enforced by `tests/test_refusal.js`)

- **File Line Bounds**: Every `.js` source file in the repository (`core/`, `shell/`, `tests/`) **must** be between **16 and 256 lines** (`16..=256`), and every line **must** be at most **128 characters** (`<= 128`).
- **Directory Density**: Every directory in the repository (`root`, `tests/`, `core/`, `shell/`, and all subdirectories) **must** contain **at most 8 visible entries** (`<= 8`).
- **Banned Generic Names**: Generic grab-bag names (`util`, `utils`, `lib`, `helper`, `helpers`, `common`, `misc`, `shared`, `base`, `core`, `types`, `mod`) are strictly forbidden, the single exception being the repository-root `core/` domain tree that the openOODA anatomy mandates.
- **2-Line SPDX + Concise Module Header**:
   - Line 1 of every `.js` file must be `// SPDX-License-Identifier: GPL-3.0-or-later`.
   - Line 2 of every `.js` file must be a concise single-line module description (`// <Concise module description>`).

---

## 3. Process-Boundary & GNOME Shell / EGO Lifecycle Invariants (`tests/test_refusal.js`)

- **ES2022 Strictness**: Zero `var` declarations (`const`/`let` only) and zero loose equality operators (`===`/`!==` only).
- **Process Boundary Separation**: `shell/prefs.js` runs in the GTK4 `gnome-extensions-app` process. Neither `prefs.js` nor any module in its import chain (`core/tray/dbus_specs.js`, `core/tray/sni_properties.js`, `core/ui/icon_style.js`, `core/ui/settings/gsettings.js`, `shell/ui/settings/color.js`, `shell/ui/settings/icons_page.js`, `shell/ui/settings/prefs_pages.js`, `shell/ui/settings/rows.js`, `shell/ui/settings/tray_page.js`) may import compositor-only typelibs (`gi://Meta`, `gi://Clutter`, `gi://St`, `gi://Shell`, `resource:///org/gnome/shell/*`).
- **Deterministic EGO Teardown**: `shell/extension.js` performs zero top-level work at import time and deterministically cleans up all `Gio.bus_own_name_on_connection` handles, `Gio.bus_watch_name_on_connection` watchers, exported D-Bus objects, `Gio.Cancellable` instances, named `GLib` timers, panel buttons, and `Shell.TrayManager` instances on `disable()`.

---

## 4. Functional Page Map

### Verification & Test Suite (`tests/` — 2 pages)
- [`tests/test_functional.js`](tests/test_functional.js): Headless behavioural suite covering the settings contract, the D-Bus and SNI property contracts, the rendered labels, and the GTK4 / Libadwaita preferences (`gjs -m tests/test_functional.js`).
- [`tests/test_refusal.js`](tests/test_refusal.js): Zero-dependency GJS architectural lint, Page Rule (`16..=256` lines, `<= 128` chars/line, `<= 8` entries/dir), process-boundary check, invariant checks, and installed-layout resolver check (`gjs -m tests/test_refusal.js`).

### GNOME Shell Extension (`core/` + `shell/` — 19 JS pages across 2 domain trees)
- **Root Entrypoints**:
  - [`shell/extension.js`](shell/extension.js): `ShoalExtension extends Extension` EGO lifecycle entrypoint.
  - [`shell/prefs.js`](shell/prefs.js): `ShoalPreferences extends ExtensionPreferences` 3-tab GTK4 / Libadwaita preferences UI.
- **StatusNotifier & Legacy Tray Engine (`core/tray/` + `shell/tray/` — 10 pages)**:
  - [`watcher.js`](shell/tray/watcher.js): GNOME Shell coordinator managing indicator lifecycles, theme CSS loading, settings bindings, and `LegacyTray`.
  - [`watcher_bus.js`](shell/tray/watcher_bus.js): `org.kde.StatusNotifierWatcher` / `org.freedesktop.StatusNotifierWatcher` D-Bus export, name ownership, and async `ListNames` scanner.
  - [`item_proxy.js`](shell/tray/item_proxy.js): Async `StatusNotifierItem` (`org.kde` / `org.ayatana` / `org.freedesktop`) D-Bus property fetcher, signal subscriber, and click/scroll dispatcher.
  - [`sni_properties.js`](core/tray/sni_properties.js): Pure `StatusNotifierItem` interface lists, signal names, initial state factory, and property dictionary unpacker.
  - [`panel_icon.js`](shell/tray/panel_icon.js): `ShoalPanelIcon extends PanelMenu.Button` rendering resolved icons with Clutter shader effects and pointer/scroll actions.
  - [`icon_resolver.js`](shell/tray/icon_resolver.js): `IconThemePath` file lookup cache, FNV-1a pixmap hashing, and `St.ImageContent` ARGB32 icon resolver.
  - [`dbus_menu.js`](shell/tray/dbus_menu.js): Async `com.canonical.dbusmenu` client (`GetLayout`, `AboutToShow`, `Event`) and reload deferral coordinator.
  - [`menu_builder.js`](shell/tray/menu_builder.js): Bounded GNOME Shell `PopupMenu` tree builder (`MAX_MENU_ITEMS = 96`, `MAX_MENU_DEPTH = 3`) and shared Shoal Preferences menu item helper.
  - [`dbus_specs.js`](core/tray/dbus_specs.js): In-memory D-Bus XML introspection specs, SNI service address parser, and ARGB32-to-RGBA byte converter.
  - [`legacy_tray.js`](shell/tray/legacy_tray.js): `Shell.TrayManager` X11/XWayland legacy system tray wrapper.
- **UI, Styling & Settings (`core/ui/` + `shell/ui/` — 7 JS pages + stylesheet)**:
  - [`icon_style.js`](core/ui/icon_style.js), [`stylesheet.css`](shell/ui/stylesheet.css)
  - `core/ui/settings/`: [`gsettings.js`](core/ui/settings/gsettings.js) (settings wrapper, tray positions, middle-click actions)
  - `shell/ui/settings/`: [`color.js`](shell/ui/settings/color.js) (CSS color parser, sRGB relative luminance calculator, and 5-extension `SUITE_COLOR_TARGETS` sync), [`rows.js`](shell/ui/settings/rows.js) (shared Adw row builders), [`prefs_pages.js`](shell/ui/settings/prefs_pages.js) (accent border presets and the About & Support page), [`tray_page.js`](shell/ui/settings/tray_page.js) (Tray page), [`icons_page.js`](shell/ui/settings/icons_page.js) (Icons page)
