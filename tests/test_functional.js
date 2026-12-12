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
    unpack_bool, unpack_pixmaps, unpack_str,
} from '../core/tray/sni_properties.js';
import {
    DEFAULT_PANEL_ICON_SIZE, build_icon_inline_style, build_indicator_style_classes,
    compute_effect_params, compute_effective_icon_size, compute_icon_opacity,
    compute_scaled_icon_size, resolve_panel_box_name,
} from '../core/ui/icon_style.js';
import {
    SUITE_COLOR_TARGETS, format_rgba, is_dark_rgba, parse_rgba, sync_color_across_suite, text_color_for_css,
} from '../shell/ui/settings/color.js';
import { ExtensionSettings, MIDDLE_CLICK_ACTIONS, TRAY_POSITIONS } from '../core/ui/settings/gsettings.js';
import { BORDER_PRESETS, build_about_page } from '../shell/ui/settings/prefs_pages.js';
import { WatcherBus } from '../shell/tray/watcher_bus.js';

const DECODER = new TextDecoder('utf-8');
const REPO_ROOT = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_path();

function assert(cond, msg) {
    if (!cond) throw new Error(`Verification failed: ${msg}`);
}

function build_settings(tmp_dir) {
    const schema_xml = 'org.gnome.shell.extensions.shoal.gschema.xml';
    const dst_xml = Gio.File.new_for_path(GLib.build_filenamev([tmp_dir, schema_xml]));
    Gio.File.new_for_path(GLib.build_filenamev([REPO_ROOT, 'shell', 'schemas', schema_xml]))
        .copy(dst_xml, Gio.FileCopyFlags.OVERWRITE, null, null);
    assert(Gio.Subprocess.new(['glib-compile-schemas', tmp_dir], Gio.SubprocessFlags.NONE).wait_check(null),
        'glib-compile-schemas');
    const src = Gio.SettingsSchemaSource.new_from_directory(tmp_dir, Gio.SettingsSchemaSource.get_default(), false);
    const mem_backend = Gio.memory_settings_backend_new();
    const ext_settings = new Gio.Settings({
        settings_schema: src.lookup('org.gnome.shell.extensions.shoal', true),
        backend: mem_backend,
    });
    const s = new ExtensionSettings(ext_settings);
    const suite_dir = GLib.build_filenamev([tmp_dir, 'shoal@studio2201.github.io', 'schemas']);
    const suite_comp = GLib.build_filenamev([suite_dir, 'gschemas.compiled']);
    GLib.mkdir_with_parents(suite_dir, 0o755);
    Gio.File.new_for_path(GLib.build_filenamev([tmp_dir, 'gschemas.compiled']))
        .copy(Gio.File.new_for_path(suite_comp), Gio.FileCopyFlags.OVERWRITE, null, null);
    assert(SUITE_COLOR_TARGETS.length === 5 &&
        sync_color_across_suite('#6ad7e1', tmp_dir, mem_backend) === 1 &&
        s.attention_color_rgba() === 'rgba(106, 215, 225, 1)', 'suite sync');
    s.reset_defaults();
    for (const p of [suite_comp, suite_dir, GLib.build_filenamev([tmp_dir, 'shoal@studio2201.github.io'])]) {
        Gio.File.new_for_path(p).delete(null);
    }
    return { ext_settings, s, dst_xml };
}

function verify_settings_contract(s) {
    assert(s.tray_pos() === 'right' && s.tray_order() === 1 && s.compact_mode() && s.legacy_tray_enabled(),
        'defaults');
    assert(s.icon_size() === 0 && s.icon_opacity() === 255 &&
        s.icon_saturation() === 0 && s.attention_color_rgba() === 'rgba(255, 0, 0, 1)', 'icon defaults');
    assert(TRAY_POSITIONS.length === 3 && MIDDLE_CLICK_ACTIONS.length === 3 && BORDER_PRESETS.length === 4, 'enums');
    assert(text_color_for_css('rgb(0,0,0)') === '#ffffff' &&
        is_dark_rgba(parse_rgba('#000')) && format_rgba(parse_rgba('#f00')) === 'rgba(255, 0, 0, 1)',
        'color helpers');
    s.set_tray_pos('left');
    assert(s.tray_pos() === 'left' && resolve_panel_box_name(s.tray_pos()) === 'left', 'tray pos left');
    s.set_tray_pos('invalid');
    assert(s.tray_pos() === 'right' && resolve_panel_box_name(s.tray_pos()) === 'right', 'tray pos fallback');
    s.set_icon_size(99);
    assert(s.icon_size() === 48 && compute_effective_icon_size(s.icon_size()) === 48, 'clamp max icon size');
    s.set_icon_size(8);
    assert(s.icon_size() === 16 && compute_effective_icon_size(0) === DEFAULT_PANEL_ICON_SIZE, 'clamp min icon size');
    s.set_icon_opacity(NaN);
    assert(s.icon_opacity() === 255, 'NaN opacity defaults to 255');
    s.set_icon_opacity(10);
    assert(s.icon_opacity() === 64 && compute_icon_opacity(999) === 255, 'clamp opacity');
    s.set_icon_saturation(0.75);
    s.set_icon_brightness(-0.25);
    s.set_icon_contrast(0.5);
    const fx = compute_effect_params(s.icon_saturation(), s.icon_brightness(), s.icon_contrast());
    assert(fx.has_desaturate && fx.has_brightness_contrast && fx.desaturate === 0.75, 'effect math');
    assert(build_indicator_style_classes(true, true).includes('shoal-indicator-attention'), 'style classes');
    assert(build_icon_inline_style(24) === 'icon-size: 24px;' &&
        build_icon_inline_style(0, true, '#2ec27e').includes('rgba(46, 194, 126, 1)') &&
        !build_icon_inline_style(0), 'inline style');
    s.reset_defaults();
    assert(s.tray_pos() === 'right' && s.icon_size() === 0, 'reset defaults');
}

function verify_dbus_contract() {
    assert(WATCHER_XML.includes('org.kde.StatusNotifierWatcher') &&
        FDO_WATCHER_XML.includes('org.freedesktop.StatusNotifierWatcher'), 'dbus xml');
    const p1 = parse_sni_service('/org/ayatana/NotificationItem/steam', ':1.42');
    const p2 = parse_sni_service('org.kde.StatusNotifierItem-99-1', ':1.99');
    assert(p1.bus_name === ':1.42' && p1.obj_path === '/org/ayatana/NotificationItem/steam' &&
        p2.obj_path === '/StatusNotifierItem', 'sni parse');
    const rgba = argb32_to_rgba(new Uint8Array([128, 255, 10, 20, 255, 11, 22, 33, 0, 99, 88, 77]), 3);
    assert(rgba[0] === 128 && rgba[1] === 5 && rgba[2] === 10 && rgba[3] === 128,
        'ARGB32 -> premultiplied RGBA conversion (partial alpha)');
    assert(rgba[4] === 11 && rgba[5] === 22 && rgba[6] === 33 && rgba[7] === 255,
        'ARGB32 -> RGBA fast-path (a === 255)');
    assert(rgba[8] === 0 && rgba[9] === 0 && rgba[10] === 0 && rgba[11] === 0,
        'ARGB32 -> RGBA fast-path (a === 0)');
    const best_px = select_best_pixmap([[16, 16, new Uint8Array(16 * 16 * 4)],
        [24, 24, new Uint8Array(24 * 24 * 4)], [512, 512, new Uint8Array(512 * 512 * 4)]], 512);
    assert(best_px && best_px.width === 512, 'select_best_pixmap 512');
    const dm_dict = new GLib.Variant('a{sv}',
        { label: new GLib.Variant('s', 'Settings'), enabled: new GLib.Variant('b', true) });
    assert(unpack_variant(dm_dict.unpack().label, '') === 'Settings' &&
        unpack_variant(dm_dict.unpack().enabled, false) === true, 'unpack_variant a{sv}');
    assert(strip_mnemonic_underscores('E_xit') === 'Exit' &&
        strip_mnemonic_underscores('Pr_eferences') === 'Preferences' &&
        strip_mnemonic_underscores('_Open foo__bar') === 'Open foo_bar', 'mnemonic strip');
    assert(is_valid_dbus_menu_path('/MenuBar') && !is_valid_dbus_menu_path('/') &&
        !is_valid_dbus_menu_path('/NO_DBUSMENU') && !is_valid_dbus_menu_path(''), 'dbusmenu path');
    assert(is_sni_scan_name('org.freedesktop.StatusNotifierItem-9-1') &&
        is_sni_scan_name('org.kde.StatusNotifierItem-9-1') &&
        !is_sni_scan_name('org.example.Tray'), 'sni scan prefixes');
    assert(compute_scaled_icon_size(0, 2) === 32 && compute_scaled_icon_size(20, 2) === 40, 'legacy scale');
}

function verify_sni_properties_contract() {
    assert(SNI_IFACES.length === 3 && SNI_SIGNAL_NAMES.includes('NewMenu') &&
        SNI_SIGNAL_NAMES.includes('NewIconThemePath'), 'sni descriptors');
    const state = create_initial_item_state();
    assert(state.status === 'Active' && state.category === 'ApplicationStatus' &&
        state.item_is_menu === false && state.icon_pixmap.length === 0, 'sni initial state');
    const props_v = new GLib.Variant('a{sv}', {
        Id: new GLib.Variant('s', 'nextcloud'),
        Title: new GLib.Variant('s', 'Nextcloud'),
        Status: new GLib.Variant('s', 'NeedsAttention'),
        IconName: new GLib.Variant('s', 'nextcloud'),
        Menu: new GLib.Variant('o', '/MenuBar'),
        ItemIsMenu: new GLib.Variant('b', true),
        XAyatanaLabel: new GLib.Variant('s', '2'),
        ToolTip: new GLib.Variant('(sa(iiay)ss)', ['icon', [], 'Syncing', 'Details']),
    });
    const dict = props_v.unpack();
    assert(unpack_str(dict, 'Id') === 'nextcloud' && unpack_bool(dict, 'ItemIsMenu') === true &&
        unpack_pixmaps(dict, 'IconPixmap').length === 0, 'sni unpack helpers');
    apply_sni_properties(state, dict, ':1.88');
    assert(state.id === 'nextcloud' && state.title === 'Nextcloud' && state.status === 'NeedsAttention' &&
        state.menu_path === '/MenuBar' && state.item_is_menu === true && state.label === '2' &&
        state.tooltip_title === 'Syncing', 'apply_sni_properties');
    apply_sni_properties(state, {}, ':1.88');
    assert(state.id === 'nextcloud' && state.title === 'Nextcloud' && state.status === 'Active',
        'apply_sni_properties retains id/title on partial update');
}

function assert_labels_rendered(w, Gtk) {
    if (!w) return;
    if (w instanceof Gtk.Label) {
        const txt = w.get_text() || '';
        assert(!txt.includes('&amp;'), `Unescaped &amp; in rendered Gtk.Label text: ${txt}`);
        if (w.get_visible()) assert(txt.trim().length > 0, 'Empty visible Gtk.Label');
    }
    for (let c = w.get_first_child?.(); c; c = c.get_next_sibling?.()) {
        assert_labels_rendered(c, Gtk);
    }
}

async function verify_gtk_contract(ext_settings) {
    let Gtk = null;
    let Adw = null;
    try {
        Gtk = (await import('gi://Gtk?version=4.0')).default;
        Adw = (await import('gi://Adw?version=1')).default;
    } catch (_e) {
        /* headless environment without GTK4/Adw typelibs */
    }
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
    bus.RegisterStatusNotifierItemAsync(['org.kde.StatusNotifierItem-99-1'], inv);
    bus.RegisterStatusNotifierItemAsync(['org.kde.StatusNotifierItem-99-2'], inv);
    bus.RegisterStatusNotifierItemAsync(['/StatusNotifierItem'], inv);
    bus.destroy();
    assert(regs.length === 3 && regs[0][2] === null && regs[1][2] === null &&
        regs[2][0] === ':1.42' && regs[2][2] === ':1.42', 'WatcherBus owner vs sender');

    const read = (rel) => DECODER.decode(GLib.file_get_contents(GLib.build_filenamev([REPO_ROOT, rel]))[1]);
    const ext = read('shell/extension.js');
    const watcher = read('shell/tray/watcher.js');
    const legacy = read('shell/tray/legacy_tray.js');
    const panel = read('shell/tray/panel_icon.js');
    const dm = read('shell/tray/dbus_menu.js');
    const mb = read('shell/tray/menu_builder.js');
    const proxy = read('shell/tray/item_proxy.js');
    const res = read('shell/tray/icon_resolver.js');
    assert(!ext.includes('unload_theme') && watcher.includes('was_loading') && watcher.includes('this._refresh_all_icons()') &&
        /ctx\.connect\('changed'[\s\S]{0,60}if \(this\._loading_theme\) return;/.test(watcher), 'watcher theme guard');
    assert(watcher.includes('this._owner_keys.delete(entry.owner_key)') &&
        watcher.includes('this._items.has(target_key)'), 'watcher owner_keys hygiene');
    assert(legacy.includes('BUTTON_RELEASE') && legacy.includes('KEY_PRESS') &&
        legacy.includes('if (t === Clutter.EventType.KEY_RELEASE) tray_icon.click?.(event);') &&
        legacy.split('tray_icon.click').length === 3 && legacy.includes('SHIFT_MASK'), 'legacy click/shift contract');
    assert(panel.includes('_setOpenedSubMenu') && panel.includes('track_open_submenu') &&
        panel.includes('Gio.FileIcon) this._icon.gicon = null;') &&
        panel.includes('_open_context_menu') && panel.includes('SHIFT_MASK'), 'panel_icon submenus & FileIcon');
    assert(mb.includes("'Loading…'") && mb.includes('reactive: false') &&
        mb.includes('close_submenu_descendants(open_submenus, submenu, true)') &&
        mb.includes('_shoal_alive = true') && mb.includes('_shoal_alive = false'), 'menu_builder lifecycle');
    assert(dm.includes('this._open_submenus.size > 0') && dm.includes('this._menu_gen') &&
        dm.includes('target_menu._shoal_alive === false') && dm.includes('sub_gen !== target_menu._shoal_sub_gen') &&
        dm.includes('depth + 1') && !dm.includes('DBusCallFlags.NONE') && !proxy.includes('DBusCallFlags.NONE'),
    'dbus_menu deferral/gen/alive & NO_AUTO_START');
    assert(res.includes('GLib.file_test(cached_path') && res.includes("prev_key === 'fallback'") &&
        res.includes('theme_file || wanted.startsWith') && !res.includes('set_bytes.length'), 'icon_resolver');
}

async function verify_behavioral_and_gtk_suite() {
    const tmp_dir = GLib.dir_make_tmp('shoal-verify-XXXXXX');
    const { ext_settings, s, dst_xml } = build_settings(tmp_dir);
    verify_settings_contract(s);
    verify_dbus_contract();
    verify_sni_properties_contract();
    verify_tray_regressions();
    await verify_gtk_contract(ext_settings);
    dst_xml.delete(null);
    Gio.File.new_for_path(GLib.build_filenamev([tmp_dir, 'gschemas.compiled'])).delete(null);
    Gio.File.new_for_path(tmp_dir).delete(null);
}

await verify_behavioral_and_gtk_suite();
print('OK: the headless behavioural suite passed.');
