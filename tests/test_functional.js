// SPDX-License-Identifier: GPL-3.0-or-later
// Headless behavioural test suite: the extension logic must keep working.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import {
    FDO_WATCHER_XML, WATCHER_XML, argb32_to_rgba, is_sni_scan_name, is_valid_dbus_menu_path,
    parse_sni_service, select_best_pixmap, strip_mnemonic_underscores, unpack_variant,
} from '../core/tray/dbus_specs.js';
import {
    SNI_IFACES, SNI_SIGNAL_NAMES, apply_sni_properties, create_initial_item_state,
    has_pixmaps, resolve_pixmaps, unpack_bool, unpack_pixmaps, unpack_str,
} from '../core/tray/sni_properties.js';
import {
    DEFAULT_PANEL_ICON_SIZE, build_icon_inline_style, compute_effect_params,
    compute_effective_icon_size, compute_icon_opacity, compute_scaled_icon_size, resolve_panel_box_name,
} from '../core/ui/icon_style.js';
import {
    SUITE_COLOR_TARGETS, format_rgba, is_dark_rgba, parse_rgba, sync_color_across_suite, text_color_for_css,
} from '../shell/ui/settings/color.js';
import { ExtensionSettings, MIDDLE_CLICK_ACTIONS, TRAY_POSITIONS } from '../core/ui/settings/gsettings.js';
import { BORDER_PRESETS, build_about_page } from '../shell/ui/settings/prefs_pages.js';
import { ItemProxy } from '../shell/tray/item_proxy.js';
import { WatcherBus } from '../shell/tray/watcher_bus.js';

const DECODER = new TextDecoder('utf-8');
const REPO_ROOT = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_path();

function assert(cond, msg) {
    if (!cond) throw new Error(`Verification failed: ${msg}`);
}

function build_settings(tmp_dir) {
    const schema_xml = 'org.gnome.shell.extensions.shoal.gschema.xml';
    const dst_xml = Gio.File.new_for_path(GLib.build_filenamev([tmp_dir, schema_xml]));
    Gio.File.new_for_path(GLib.build_filenamev([REPO_ROOT, 'shell', 'schemas', schema_xml])).copy(
        dst_xml, Gio.FileCopyFlags.OVERWRITE, null, null);
    assert(Gio.Subprocess.new(['glib-compile-schemas', tmp_dir], Gio.SubprocessFlags.NONE).wait_check(null), 'schemas');
    const src = Gio.SettingsSchemaSource.new_from_directory(tmp_dir, Gio.SettingsSchemaSource.get_default(), false);
    const mem_backend = Gio.memory_settings_backend_new();
    const ext_settings = new Gio.Settings({
        settings_schema: src.lookup('org.gnome.shell.extensions.shoal', true), backend: mem_backend });
    const s = new ExtensionSettings(ext_settings);
    const suite_dir = GLib.build_filenamev([tmp_dir, 'shoal@studio2201.github.io', 'schemas']);
    const suite_comp = GLib.build_filenamev([suite_dir, 'gschemas.compiled']);
    GLib.mkdir_with_parents(suite_dir, 0o755);
    Gio.File.new_for_path(GLib.build_filenamev([tmp_dir, 'gschemas.compiled'])).copy(
        Gio.File.new_for_path(suite_comp), Gio.FileCopyFlags.OVERWRITE, null, null);
    assert(SUITE_COLOR_TARGETS.length === 5 && sync_color_across_suite('#6ad7e1', tmp_dir, mem_backend) === 1 &&
        s.attention_color_rgba() === 'rgba(106, 215, 225, 1)', 'suite sync');
    s.reset_defaults();
    for (const p of [suite_comp, suite_dir, GLib.build_filenamev([tmp_dir, 'shoal@studio2201.github.io'])])
        Gio.File.new_for_path(p).delete(null);
    return { ext_settings, s, dst_xml };
}

function verify_settings_contract(s, ext_settings) {
    assert(s.tray_pos() === 'right' && s.tray_order() === 1 && s.compact_mode() && s.legacy_tray_enabled() &&
        s.icon_size() === 0 && s.icon_opacity() === 255 && s.icon_saturation() === 0 &&
        s.attention_color_rgba() === 'rgba(255, 0, 0, 1)' && TRAY_POSITIONS.length === 3 &&
        MIDDLE_CLICK_ACTIONS.length === 3 && BORDER_PRESETS.length === 4 && text_color_for_css('rgb(0,0,0)') === '#ffffff' &&
        is_dark_rgba(parse_rgba('#000')) && format_rgba(parse_rgba('#f00')) === 'rgba(255, 0, 0, 1)', 'defaults & color');
    for (const [set, get, val, exp] of [['set_tray_pos', 'tray_pos', 'left', 'left'],
        ['set_tray_pos', 'tray_pos', 'invalid', 'right'], ['set_icon_size', 'icon_size', 99, 48],
        ['set_icon_size', 'icon_size', 8, 16], ['set_icon_opacity', 'icon_opacity', NaN, 255],
        ['set_icon_opacity', 'icon_opacity', 10, 64]]) {
        s[set](val);
        assert(s[get]() === exp, `${set}(${val})`);
    }
    ext_settings.set_uint('icon-size', 32);
    assert(s.icon_size() === 32 && s._cache.get('icon-size') === 32 && resolve_panel_box_name('left') === 'left' &&
        compute_effective_icon_size(0) === DEFAULT_PANEL_ICON_SIZE && compute_icon_opacity(999) === 255, 'clamps & cache');
    s.set_icon_saturation(0.75);
    s.set_icon_brightness(-0.25);
    s.set_icon_contrast(0.5);
    const fx = compute_effect_params(s.icon_saturation(), s.icon_brightness(), s.icon_contrast());
    assert(fx.has_desaturate && fx.has_brightness_contrast && fx.desaturate === 0.75 &&
        build_icon_inline_style(24) === 'icon-size: 24px;' && !build_icon_inline_style(0) &&
        build_icon_inline_style(0, true, '#2ec27e').includes('rgba(46, 194, 126, 1)') &&
        build_icon_inline_style(0, true, 'rgba(46, 194, 126, 1)') === 'color: rgba(46, 194, 126, 1);', 'fx & style');
    s.reset_defaults();
    assert(s.tray_pos() === 'right' && s.icon_size() === 0 && s.icon_opacity() === 255, 'reset defaults');
}

function verify_dbus_contract() {
    const p1 = parse_sni_service('/org/ayatana/NotificationItem/steam', ':1.42');
    const p2 = parse_sni_service('org.kde.StatusNotifierItem-99-1', ':1.99');
    const rgba = argb32_to_rgba(new Uint8Array([128, 255, 10, 20, 255, 11, 22, 33, 0, 99, 88, 77]), 3);
    const best_px = select_best_pixmap([[16, 16, new Uint8Array(16 * 16 * 4)],
        [24, 24, new Uint8Array(24 * 24 * 4)], [512, 512, new Uint8Array(512 * 512 * 4)]], 512);
    const dm_dict = new GLib.Variant('a{sv}', {
        label: new GLib.Variant('s', 'Settings'), enabled: new GLib.Variant('b', true) }).unpack();
    assert(WATCHER_XML.includes('org.kde.StatusNotifierWatcher') && p1.bus_name === ':1.42' &&
        FDO_WATCHER_XML.includes('org.freedesktop.StatusNotifierWatcher') &&
        p1.obj_path === '/org/ayatana/NotificationItem/steam' && p2.obj_path === '/StatusNotifierItem' &&
        rgba[0] === 128 && rgba[1] === 5 && rgba[2] === 10 && rgba[3] === 128 && rgba[4] === 11 && rgba[7] === 255 &&
        rgba[8] === 0 && rgba[11] === 0 && best_px?.width === 512 && unpack_variant(dm_dict.label, '') === 'Settings' &&
        unpack_variant(dm_dict.enabled, false) === true && strip_mnemonic_underscores('E_xit') === 'Exit' &&
        strip_mnemonic_underscores('_Open foo__bar') === 'Open foo_bar' && is_valid_dbus_menu_path('/MenuBar') &&
        !is_valid_dbus_menu_path('/') && !is_valid_dbus_menu_path('/NO_DBUSMENU') && !is_valid_dbus_menu_path('') &&
        is_sni_scan_name('org.freedesktop.StatusNotifierItem-9-1') && !is_sni_scan_name('org.example.Tray') &&
        compute_scaled_icon_size(0, 2) === 32 && compute_scaled_icon_size(20, 2) === 40, 'dbus specs');
}

function verify_sni_properties_contract() {
    const state = create_initial_item_state();
    assert(SNI_IFACES.length === 3 && SNI_SIGNAL_NAMES.includes('NewMenu') &&
        SNI_SIGNAL_NAMES.includes('NewIconThemePath') && !SNI_SIGNAL_NAMES.includes('NewOverlayIcon') &&
        state.status === 'Active' && !('category' in state) && !('overlay_icon_name' in state) &&
        state.item_is_menu === false && state.icon_pixmap.length === 0, 'sni descriptors & initial state');
    const v = (t, x) => new GLib.Variant(t, x);
    const px_v = v('a(iiay)', [[16, 16, new Uint8Array(16 * 16 * 4)]]);
    const dict = v('a{sv}', {
        Id: v('s', 'nextcloud'), Title: v('s', 'Nextcloud'), Status: v('s', 'NeedsAttention'),
        IconName: v('s', 'nextcloud'), IconPixmap: px_v, Menu: v('o', '/MenuBar'), ItemIsMenu: v('b', true),
        XAyatanaLabel: v('s', '2'), ToolTip: v('(sa(iiay)ss)', ['icon', [], 'Sync', 'Det']),
    }).unpack();
    assert(unpack_str(dict, 'Id') === 'nextcloud' && unpack_bool(dict, 'ItemIsMenu') &&
        unpack_pixmaps(dict, 'IconPixmap').length === 1 && apply_sni_properties(state, dict, ':1.88') === state &&
        state.id === 'nextcloud' && state.status === 'NeedsAttention' && state.menu_path === '/MenuBar' &&
        state.icon_pixmap.length === 0 && has_pixmaps(state) && resolve_pixmaps(state).length === 1, 'lazy pixmaps');
    apply_sni_properties(state, { Status: new GLib.Variant('s', 'Passive') }, ':1.88', true);
    assert(state.id === 'nextcloud' && state.icon_name === 'nextcloud' && state.status === 'Passive', 'partial delta');
    apply_sni_properties(state, {}, ':1.88');
    assert(state.id === 'nextcloud' && state.title === 'Nextcloud' && state.status === 'Active', 'full snapshot');
    let updates = 0;
    const proxy = new ItemProxy(':1.88', '/StatusNotifierItem', () => (updates += 1), null, false);
    proxy._on_sni_signal('NewStatus', v('(s)', ['NeedsAttention']));
    proxy._on_sni_signal('XAyatanaNewLabel', v('(ss)', ['7', '']));
    proxy._on_properties_changed(v('(sa{sv}as)', ['org.kde.StatusNotifierItem', { IconPixmap: px_v }, []]));
    assert(updates === 3 && proxy.status === 'NeedsAttention' && proxy.label === '7' && proxy._icon_rev === 1 &&
        proxy.icon_pixmap.length === 0 && has_pixmaps(proxy), 'ItemProxy signals & lazy px');
    proxy._on_sni_signal('NewStatus', v('(s)', ['Active']));
    assert(proxy._icon_rev === 1 && proxy.status === 'Active', 'NewStatus keeps _icon_rev unchanged');
    proxy._on_sni_signal('NewIconThemePath', v('(s)', ['/tmp/theme']));
    proxy._on_sni_signal('NewIcon', null);
    proxy._apply_props({ IconThemePath: v('s', '/tmp/theme') });
    assert(proxy._icon_rev === 3 && proxy.icon_theme_path === '/tmp/theme', 'NewIcon & NewIconThemePath bump _icon_rev');
    proxy.destroy();
    assert(proxy.icon_pixmap.length === 0 && proxy._icon_pixmap_v === null, 'ItemProxy destroy clears pixmaps');
}

function assert_labels_rendered(w, Gtk) {
    if (!w) return;
    if (w instanceof Gtk.Label) {
        const txt = w.get_text() || '';
        assert(!txt.includes('&amp;'), `Unescaped &amp; in rendered Gtk.Label text: ${txt}`);
        if (w.get_visible()) assert(txt.trim().length > 0, 'Empty visible Gtk.Label');
    }
    for (let c = w.get_first_child?.(); c; c = c.get_next_sibling?.()) assert_labels_rendered(c, Gtk);
}

async function verify_gtk_contract(ext_settings) {
    const [Gtk, Adw] = await Promise.all(['gi://Gtk?version=4.0', 'gi://Adw?version=1']
        .map((u) => import(u).then((m) => m.default))).catch(() => [null, null]);
    if (!Gtk || !Adw || !Gtk.init_check()) return;
    Adw.init();
    const page_a = build_about_page();
    assert(page_a.get_title() === 'About & Support', 'GTK4 pages');
    let root_to_walk = [page_a];
    const gres = '/usr/share/gnome-shell/org.gnome.Shell.Extensions.src.gresource';
    if (Gio.File.new_for_path(gres).query_exists(null)) {
        try {
            Gio.resources_register(Gio.Resource.load(gres));
            const { default: ShoalPreferences } = await import('../shell/prefs.js');
            const prefs = Object.create(ShoalPreferences.prototype);
            const win = new Adw.PreferencesWindow();
            prefs.getSettings = () => ext_settings;
            prefs.fillPreferencesWindow(win);
            root_to_walk = [win];
        } catch (e) {
            if (!String(e).includes('Typelib file for namespace')) throw e;
        }
    }
    for (const root of root_to_walk) assert_labels_rendered(root, Gtk);
}

function verify_tray_regressions() {
    const regs = [];
    const bus = new WatcherBus((b, p, o) => regs.push([b, p, o]), () => []);
    const inv = { get_sender: () => ':1.42', return_value: () => {}, return_dbus_error: () => {} };
    for (const a of ['org.kde.StatusNotifierItem-99-1', 'org.kde.StatusNotifierItem-99-2', '/StatusNotifierItem'])
        bus.RegisterStatusNotifierItemAsync([a], inv);
    bus.destroy();
    assert(regs.length === 3 && regs[0][2] === null && regs[1][2] === null &&
        regs[2][0] === ':1.42' && regs[2][2] === ':1.42', 'WatcherBus owner vs sender');
    const read = (rel) => DECODER.decode(GLib.file_get_contents(GLib.build_filenamev([REPO_ROOT, rel]))[1]);
    const has = (src, keys, msg) => keys.forEach((k) => assert(src.includes(k), `${msg}: ${k}`));
    const [ext, watcher, legacy, panel, dm, mb, proxy, res, gs] = ['shell/extension.js', 'shell/tray/watcher.js',
        'shell/tray/legacy_tray.js', 'shell/tray/panel_icon.js', 'shell/tray/dbus_menu.js', 'shell/tray/menu_builder.js',
        'shell/tray/item_proxy.js', 'shell/tray/icon_resolver.js', 'core/ui/settings/gsettings.js'].map(read);
    has(watcher, ['was_loading', 'this._refresh_all_icons()', 'get_custom_stylesheets()', 'this._scale_factor',
        'if (loaded) this._current_theme = theme;', 'this._owner_keys.delete(entry.owner_key)',
        'this._items.has(target_key)'], 'watcher');
    assert(!ext.includes('unload_theme') && !watcher.includes('has_key(') && gs.includes('this.ext.delay()') &&
        gs.includes('this.ext.apply()') && watcher.indexOf('this.bus.destroy()') <
        watcher.lastIndexOf('this._unregister_item(key)') && watcher.indexOf('this._scale_factor = next_scale') <
        watcher.indexOf('this._refresh_all_icons()') && /ctx\.connect\('changed'[\s\S]{0,60}if \(this\._loading_theme\) return;/
        .test(watcher), 'watcher theme/bus');
    has(legacy, ['BUTTON_RELEASE', 'KEY_PRESS', 'SHIFT_MASK', 'entry.show_prefs === show_prefs', '_sync_effect(',
        'if (t === Clutter.EventType.KEY_RELEASE) tray_icon.click(event);', 'remove_child(tray_icon)'], 'legacy');
    assert(legacy.split('tray_icon.click').length === 3 && !panel.includes('setMenu(') &&
        legacy.indexOf('this._buttons.keys()') < legacy.indexOf('unmanage_screen()'), 'legacy/panel');
    has(panel, ['_setOpenedSubMenu', 'track_open_submenu', '_onDestroy()', 'super._onDestroy()',
        'Gio.FileIcon) this._icon.gicon = null;', '_open_context_menu',
        'is_attn ? this.settings.attention_color_rgba()'], 'panel');
    has(mb, ["'Loading…'", 'reactive: false', 'disconnect_signal', '_shoal_alive = true', '_shoal_alive = false',
        'close_submenu_descendants(open_submenus, submenu, true)'], 'menu_builder');
    const rebuild_body = dm.slice(dm.indexOf('rebuild_popup_menu() {'), dm.indexOf('destroy() {'));
    has(dm, ['this._open_submenus.size > 0', 'this._menu_gen', 'this._layout_gen = 0;', 'depth + 1',
        'const gen = (this._layout_gen += 1);', 'if (gen !== this._layout_gen) return;', '!this.popup_menu?.isOpen',
        'this._dirty = true', 'GLib.Source.remove(this._reload_timer)', 'target_menu._shoal_alive === false',
        'sub_gen !== target_menu._shoal_sub_gen'], 'dbus_menu');
    assert(!rebuild_body.includes('_layout_gen') && dm.slice(dm.indexOf('destroy() {')).includes('this._layout_gen += 1;') &&
        !dm.includes('_track_submenu') && !dm.includes('DBusCallFlags.NONE') && !proxy.includes('DBusCallFlags.NONE'),
    'dbus_menu layout_gen decoupling & NO_AUTO_START');
    has(res, ['GLib.file_test(cached_path', "prev_key === 'fallback'", 'PATH_CACHE.has(cache_key)',
        "typeof cached === 'number'", 'found ?? icon_rev', 'ICON_THEME_GEN += 1;', '`named:${ICON_THEME_GEN}:',
        'ICON_THEME.rescan_if_needed()', '!has_pixmaps(proxy, is_attn)', 'Boolean(proxy.icon_theme_path)'], 'icon_resolver');
    assert(res.indexOf('prev_key ===') < res.indexOf('find_theme_file(proxy.') && !res.includes('set_bytes.length') &&
        res.indexOf('!has_pixmaps(proxy, is_attn)') < res.indexOf('has_themed_icon(wanted'), 'icon_resolver order');
}

async function verify_icon_resolver_live(tmp_dir) {
    const mod = await import('../shell/tray/icon_resolver.js').catch(() => null);
    if (!mod) return;
    const p = { icon_name: 'shoal-live-ic', attention_icon_name: '', icon_theme_path: tmp_dir,
        icon_pixmap: [], attention_icon_pixmap: [], _icon_rev: 0 };
    const r1 = mod.resolve_proxy_icon(p, 16, 1, false, '');
    assert(r1 && r1.gicon instanceof Gio.ThemedIcon, 'initial miss falls back to ThemedIcon');
    const fp = GLib.build_filenamev([tmp_dir, 'shoal-live-ic.png']);
    GLib.file_set_contents(fp, 'PNG');
    assert(mod.resolve_proxy_icon(p, 16, 1, false, r1.key) === null, 'negative cache holds before NewIcon');
    p._icon_rev = 1;
    const r2 = mod.resolve_proxy_icon(p, 16, 1, false, r1.key);
    assert(r2 && r2.gicon instanceof Gio.FileIcon, 'NewIcon _icon_rev bump overcomes negative PATH_CACHE');
    mod.clear_icon_path_cache();
    assert(mod.resolve_proxy_icon(p, 16, 1, false, r2.key)?.key !== r2.key, 'ICON_THEME_GEN invalidates prev_key');
    Gio.File.new_for_path(fp).delete(null);
}

async function verify_behavioral_and_gtk_suite() {
    const tmp_dir = GLib.dir_make_tmp('shoal-verify-XXXXXX');
    const { ext_settings, s, dst_xml } = build_settings(tmp_dir);
    verify_settings_contract(s, ext_settings);
    verify_dbus_contract();
    verify_sni_properties_contract();
    verify_tray_regressions();
    await verify_icon_resolver_live(tmp_dir);
    await verify_gtk_contract(ext_settings);
    s.destroy();
    for (const f of [dst_xml, Gio.File.new_for_path(GLib.build_filenamev([tmp_dir, 'gschemas.compiled'])),
        Gio.File.new_for_path(tmp_dir)]) f.delete(null);
}
await verify_behavioral_and_gtk_suite();
print('OK: the headless behavioural suite passed.');
