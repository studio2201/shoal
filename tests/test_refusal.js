// SPDX-License-Identifier: GPL-3.0-or-later
// Architectural lint and refusal assertions: the shape ladder must hold.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

const DECODER = new TextDecoder('utf-8');
const REPO_ROOT = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_path();
const BANNED_STEMS = new Set([
    'util', 'utils', 'lib', 'helper', 'helpers', 'common', 'misc', 'shared', 'base', 'core', 'types', 'mod',
]);
const CODE_ROOTS = ['core', 'shell'].map((name) => GLib.build_filenamev([REPO_ROOT, name]));
const is_code = (file) => CODE_ROOTS.some((root) => file.startsWith(`${root}/`));

function assert(cond, msg) { if (!cond) throw new Error(`Verification failed: ${msg}`); }
function read_text(path) {
    const [ok, bytes] = GLib.file_get_contents(path);
    assert(ok, `failed to read ${path}`);
    return DECODER.decode(bytes);
}

function strip_strings_and_line_comment(raw) {
    let out = '';
    let quote = '';
    for (let i = 0; i < raw.length; i += 1) {
        const ch = raw[i];
        if (quote) {
            if (ch === '\\') i += 1;
            else if (ch === quote) quote = '';
        } else if (ch === '\'' || ch === '"' || ch === '`') {
            quote = ch;
            out += '""';
        } else if (ch === '/' && raw[i + 1] === '/') {
            break;
        } else {
            out += ch;
        }
    }
    return out;
}
function walk_repo(dir_path, js_files, dirs) {
    dirs.push(dir_path);
    const en = Gio.File.new_for_path(dir_path).enumerate_children(
        'standard::name,standard::type', Gio.FileQueryInfoFlags.NONE, null);
    for (let info; (info = en.next_file(null)) !== null;) {
        const name = info.get_name();
        if (name.startsWith('.') || name === 'dist' || name === 'target') continue;
        const full = GLib.build_filenamev([dir_path, name]);
        if (info.get_file_type() === Gio.FileType.DIRECTORY) walk_repo(full, js_files, dirs);
        else if (name.endsWith('.js')) js_files.push(full);
    }
    en.close(null);
}
function check_js_file(file, legacy) {
    const content = read_text(file);
    const lines = content.endsWith('\n') ? content.slice(0, -1).split('\n') : content.split('\n');
    assert(lines.length >= 16 && lines.length <= 256,
        `Page Rule violation: ${file} has ${lines.length} lines (16..=256)`);
    assert(lines[0] === '// SPDX-License-Identifier: GPL-3.0-or-later', `Missing SPDX header in ${file}`);
    assert(lines[1].startsWith('// ') && lines[1].length >= 12,
        `Missing concise module description on line 2 of ${file}`);
    if (is_code(file)) {
        for (const sym of legacy) {
            assert(!content.includes(sym), `Forbidden legacy symbol '${sym}' in ${file}`);
        }
    }
    for (let idx = 0; idx < lines.length; idx += 1) {
        const raw = lines[idx];
        const ln = idx + 1;
        const code = strip_strings_and_line_comment(raw);
        assert(raw.length <= 128, `Line ${ln} of ${file} exceeds 128 chars (${raw.length})`);
        if (!is_code(file)) continue;
        assert(!code.trimStart().startsWith('var ') && !code.includes(' var ') && !code.includes('(var '),
            `Forbidden var in ${file}:${ln}`);
        for (let i = 0; i < code.length - 1; i += 1) {
            const prev = i > 0 ? code[i - 1] : '';
            const prev_eq = prev === '=' || prev === '!' || prev === '<' || prev === '>';
            const next_eq = i + 2 < code.length && code[i + 2] === '=';
            assert(!(code[i] === '=' && code[i + 1] === '=' && !prev_eq && !next_eq), `Loose == in ${file}:${ln}`);
            assert(!(code[i] === '!' && code[i + 1] === '=' && !next_eq), `Loose != in ${file}:${ln}`);
        }
    }
}

function verify_page_rules_and_lint(js_files, dirs) {
    assert(js_files.length <= 32, `Too many .js files: found ${js_files.length} (max 32)`);
    const legacy = [
        'imports.gi', 'imports.ui', 'imports.misc', 'ExtensionUtils',
        'Meta.LaterType', 'Clutter.Container', 'add_actor', 'remove_actor',
    ];
    for (const file of js_files) check_js_file(file, legacy);
    for (const dir_path of dirs) {
        const enumerator = Gio.File.new_for_path(dir_path).enumerate_children(
            'standard::name', Gio.FileQueryInfoFlags.NONE, null,
        );
        const visible = [];
        let info;
        while ((info = enumerator.next_file(null)) !== null) {
            const name = info.get_name();
            if (!name.startsWith('.') && name !== 'dist' && name !== 'target') visible.push(name);
        }
        enumerator.close(null);
        assert(visible.length <= 8,
            `Directory density violation: ${dir_path} has ${visible.length} visible entries (max 8)`);
        for (const name of visible) {
            if (dir_path === REPO_ROOT && name === 'core') continue;
            const stem = (name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : name).toLowerCase();
            assert(!BANNED_STEMS.has(stem), `Banned generic name '${name}' in ${dir_path}`);
        }
    }
}
function verify_boundaries_and_invariants() {
    const shared = [
        'shell/prefs.js', 'core/tray/dbus_specs.js', 'core/tray/sni_properties.js',
        'core/tray/syncthing_client.js', 'core/tray/service_parsers.js',
        'core/ui/icon_style.js', 'shell/ui/settings/color.js', 'core/ui/settings/gsettings.js',
        'shell/ui/settings/prefs_pages.js', 'shell/ui/settings/rows.js',
        'shell/ui/settings/tray_page.js', 'shell/ui/settings/icons_page.js',
        'shell/ui/settings/services_page.js',
    ];
    const compositor_only = ['gi://Meta', 'gi://Clutter', 'gi://St', 'gi://Shell', 'resource:///org/gnome/shell/'];
    for (const rel of shared) {
        for (const raw of read_text(GLib.build_filenamev([REPO_ROOT, rel])).split('\n')) {
            if (raw.trimStart().startsWith('//')) continue;
            for (const sym of compositor_only) {
                assert(!raw.includes(sym), `Process-boundary violation: ${rel} imports '${sym}'`);
            }
        }
    }
    const check_files = [
        'shell/extension.js', 'shell/prefs.js', 'shell/ui/settings/prefs_pages.js',
        'core/tray/sni_properties.js', 'shell/tray/watcher.js', 'shell/tray/watcher_bus.js',
        'shell/tray/item_proxy.js', 'shell/tray/panel_icon.js', 'shell/tray/icon_resolver.js',
        'shell/tray/dbus_menu.js', 'shell/tray/menu_builder.js', 'shell/tray/legacy_tray.js',
        'metadata.json', 'shell/schemas/org.gnome.shell.extensions.shoal.gschema.xml',
        'shell/ui/settings/rows.js', 'shell/ui/settings/tray_page.js', 'shell/ui/settings/icons_page.js',
        'shell/ui/settings/services_page.js', 'shell/ui/tray_tooltip.js', 'shell/ui/tray_drawer.js',
        'shell/ui/services/service_base.js', 'shell/ui/services/systemd_caffeine.js',
    ];
    const combined = check_files.map((rel) => read_text(GLib.build_filenamev([REPO_ROOT, rel]))).join('\n');
    const reqs = [
        'export default class ShoalExtension extends Extension', 'this.watcher.destroy()',
        'fillPreferencesWindow(window)', 'Adw.PreferencesPage', 'close-request',
        'Shoal Settings & About…', 'openPreferences', 'Star Shoal on GitHub',
        'Tuition, Not Coffee — Help send my daughter to college',
        'https://ubermetroid.github.io/tuition-not-coffee',
        'Derived from Ubuntu AppIndicator Support', 'org.kde.StatusNotifierWatcher',
        'org.freedesktop.StatusNotifierWatcher', '[shoal] sni-refresh', '[shoal] dbusmenu-reload',
        '"51"', '"settings-schema": "org.gnome.shell.extensions.shoal"',
        'name="tray-pos"', 'name="attention-color-rgba"', 'v1.12.1', '"name": "Studio 2201: Shoal (System Tray)"',
        'Sync Color Across Suite', 'sync_color_across_suite', 'BORDER_PRESETS',
        'this.unload_theme()', 'load_stylesheet(file)', 'Support &amp; Community',
        'NewMenu', 'NewIconThemePath', 'MAX_PATH_CACHE = 128', 'clear_icon_path_cache()',
        'this._active_names.size > 0', 'target.set_child_at_index(', '_fetch_ayatana_label()',
        'this.settings.tray_order() + this._items.size', 'Math.imul(hash ^ b[i], 16777619)',
    ];
    for (const req of reqs) assert(combined.includes(req), `Missing invariant: ${req}`);
    assert(!combined.includes('Rust installer') && !combined.includes('cargo install'), 'No Rust CLI reference');
    assert(!/vertical\s*:/.test(combined), 'No GNOME <48 St.BoxLayout vertical property');
    assert(!combined.includes('.is_destroyed(') && !combined.includes('Gio.Subprocess') && !combined.includes('GLib.spawn_'),
        'No is_destroyed() or subprocesses in extension source');
    const prefs_pages = read_text(GLib.build_filenamev([REPO_ROOT, 'shell/ui/settings/prefs_pages.js']));
    assert(!/new Gtk\.Label\(\{[^}]*&amp;/s.test(prefs_pages), 'Gtk.Label must not contain raw &amp; without use_markup');
}
function verify_tray_source_invariants() {
    const read = (rel) => read_text(GLib.build_filenamev([REPO_ROOT, rel]));
    const has = (src, keys, msg) => keys.forEach((k) => assert(src.includes(k), `${msg}: ${k}`));
    const [ext, watcher, legacy, panel, dm, mb, proxy, res, gs, tip, drw, tp, ip] = [
        'shell/extension.js', 'shell/tray/watcher.js', 'shell/tray/legacy_tray.js', 'shell/tray/panel_icon.js',
        'shell/tray/dbus_menu.js', 'shell/tray/menu_builder.js', 'shell/tray/item_proxy.js', 'shell/tray/icon_resolver.js',
        'core/ui/settings/gsettings.js', 'shell/ui/tray_tooltip.js', 'shell/ui/tray_drawer.js',
        'shell/ui/settings/tray_page.js', 'shell/ui/settings/icons_page.js'].map(read);
    has(watcher, ['was_loading', 'this._refresh_all_icons()', 'get_custom_stylesheets()', 'this._scale_factor',
        'if (loaded) this._current_theme = theme;', 'this._owner_keys.delete(entry.owner_key)',
        'this._items.has(target_key)', 'new TrayTooltip', 'new TrayDrawer', 'this.tooltip?.hide()',
        'relayout_tray_containers('], 'watcher');
    assert(!ext.includes('unload_theme') && !watcher.includes('has_key(') && gs.includes('this.ext.delay()') &&
        gs.includes('this.ext.apply()') && watcher.indexOf('this.bus.destroy()') <
        watcher.lastIndexOf('this._unregister_item(key)') && watcher.indexOf('this._scale_factor = next_scale') <
        watcher.indexOf('this._refresh_all_icons()') && watcher.indexOf('this._services = []') >= 0 &&
        watcher.indexOf('this._services = []') < watcher.indexOf('new TrayDrawer') &&
        /ctx\.connect\('changed'[\s\S]{0,60}if \(this\._loading_theme\) return;/.test(watcher), 'watcher theme/bus');
    has(legacy, ['BUTTON_RELEASE', 'KEY_PRESS', 'SHIFT_MASK', 'entry.show_prefs === show_prefs', '_sync_effect(',
        'if (t === Clutter.EventType.KEY_RELEASE) tray_icon.click(event);', 'remove_child(tray_icon)'], 'legacy');
    assert(legacy.split('tray_icon.click').length === 3 && !panel.includes('setMenu(') &&
        legacy.indexOf('this._buttons.keys()') < legacy.indexOf('unmanage_screen()'), 'legacy/panel');
    has(panel, ['_setOpenedSubMenu', 'track_open_submenu', '_onDestroy()', 'super._onDestroy()',
        'Gio.FileIcon) this._icon.gicon = null;', '_open_context_menu', 'apply_indicator_visuals(',
        'get_drawer_key()', "startsWith(':')"], 'panel');
    has(mb, ["'Loading…'", 'reactive: false', 'disconnect_signal', '_shoal_alive = true', '_shoal_alive = false',
        'close_submenu_descendants(open_submenus, submenu, true)', 'Hide in Tray Drawer', 'Show on Top Bar'], 'mb');
    const rebuild_body = dm.slice(dm.indexOf('rebuild_popup_menu() {'), dm.indexOf('destroy() {'));
    has(dm, ['this._open_submenus.size > 0', 'this._menu_gen', 'this._layout_gen = 0;', 'depth + 1',
        'const gen = (this._layout_gen += 1);', 'if (gen !== this._layout_gen) return;', '!this.popup_menu?.isOpen',
        'this._dirty = true', 'GLib.Source.remove(this._reload_timer)', 'target_menu._shoal_alive === false',
        'sub_gen !== target_menu._shoal_sub_gen'], 'dbus_menu');
    assert(!rebuild_body.includes('_layout_gen') && dm.slice(dm.indexOf('destroy() {')).includes('this._layout_gen += 1;') &&
        !dm.includes('_track_submenu') && !dm.includes('DBusCallFlags.NONE') && !proxy.includes('DBusCallFlags.NONE'), 'dm');
    has(res, ['GLib.file_test(cached_path', "prev_key === 'fallback'", 'PATH_CACHE.has(cache_key)',
        "typeof cached === 'number'", 'found ?? icon_rev', 'ICON_THEME_GEN += 1;', '`named:${ICON_THEME_GEN}:',
        'ICON_THEME.rescan_if_needed()', '!has_pixmaps(proxy, is_attn)', 'Boolean(proxy.icon_theme_path)',
        'is_attn ? settings.attention_color_rgba()', 'shoal-attention-dot'], 'res');
    assert(res.indexOf('prev_key ===') < res.indexOf('find_theme_file(proxy.') && !res.includes('set_bytes.length') &&
        res.indexOf('!has_pixmaps(proxy, is_attn)') < res.indexOf('has_themed_icon(wanted'), 'res order');
    has(tip, ['reactive: false', 'visible: false', '350', '[shoal] tooltip-dwell', 'GLib.Source.remove',
        'scale_factor', '320 * scale', 'getWorkAreaForMonitor'], 'tip');
    has(drw, ['pan-start-symbolic', 'compute_drawer_state', 'shoal-attention-dot', 'build_icon_inline_style',
        'update_for_actor', 'this._tooltip?.hide(this)', 'super._onDestroy()', 'sync_center_spacer',
        'shoal-center-spacer'], 'drw');
    assert(!drw.includes('shoal-drawer-dots.svg') && tp.includes('Show Hover Tooltips') && tp.includes('Restore') &&
        ip.includes('Show Attention Dot Badge') &&
        read('shell/ui/settings/services_page.js').includes('Show Caffeine Keep-Awake Indicator'), 'prefs');
    assert(read('shell/ui/services/service_base.js').includes('this._opts.on_menu_open?.(btn.menu)'), 'srv menu');
    has(read('shell/ui/services/sysupdate_indicator.js'), ['JobRemoved', 'Acquire', 'Install'], 'sysupdate');
    has(read('shell/ui/services/tailscale_indicator.js'), ['http://127.0.0.1:18789', '/health',
        'openclaw-gateway.service', 'shell-state.json', 'shoal-bridge.sock', 'on_primary_click', 'Dismiss All'], 'openclaw');
    has(read('shell/ui/services/podman_indicator.js'), ['statusArea?.kelp', 'Hide in Tray Drawer'], 'kelp_tray');
    assert(read('shell/icons/shoal-openclaw-symbolic.svg').includes('<svg'), 'openclaw icon');
}
function verify_installed_layout() {
    const dist = GLib.build_filenamev([REPO_ROOT, 'dist']);
    if (!Gio.File.new_for_path(dist).query_exists(null)) return;
    const pattern = /(?:from|import\()\s*['"](\.[^'"]+)['"]/g;
    const stack = [dist];
    while (stack.length > 0) {
        const dir = stack.pop();
        const enumerator = Gio.File.new_for_path(dir).enumerate_children(
            'standard::name,standard::type', Gio.FileQueryInfoFlags.NONE, null);
        for (let info; (info = enumerator.next_file(null)) !== null;) {
            const name = info.get_name();
            if (name.startsWith('.')) continue;
            const full = GLib.build_filenamev([dir, name]);
            if (info.get_file_type() === Gio.FileType.DIRECTORY) {
                stack.push(full);
                continue;
            }
            if (!name.endsWith('.js')) continue;
            for (const match of read_text(full).matchAll(pattern)) {
                const target = Gio.File.new_for_path(full).get_parent().resolve_relative_path(match[1]);
                assert(target.query_exists(null), `the installed layout does not resolve ${match[1]} from ${name}`);
            }
        }
        enumerator.close(null);
    }
}
const [js_files, dirs] = [[], []];
walk_repo(REPO_ROOT, js_files, dirs);
verify_page_rules_and_lint(js_files, dirs);
verify_boundaries_and_invariants();
verify_tray_source_invariants();
verify_installed_layout();
print(`OK: verified ${js_files.length} JS pages across ${dirs.length} directories against the shape ladder.`);
