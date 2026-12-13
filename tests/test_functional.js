// SPDX-License-Identifier: GPL-3.0-or-later
// Headless behavioural test suite: the extension logic must keep working.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import * as dbus_specs from '../core/tray/dbus_specs.js';
import * as sni_props from '../core/tray/sni_properties.js';
import * as icon_style from '../core/ui/icon_style.js';
import * as color from '../shell/ui/settings/color.js';
import { ExtensionSettings, MIDDLE_CLICK_ACTIONS, TRAY_POSITIONS } from '../core/ui/settings/gsettings.js';
import { BORDER_PRESETS, build_about_page } from '../shell/ui/settings/prefs_pages.js';
import { ItemProxy } from '../shell/tray/item_proxy.js';
import { WatcherBus } from '../shell/tray/watcher_bus.js';
const REPO_ROOT = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_path();
function assert(cond, msg) { if (!cond) throw new Error(`Verification failed: ${msg}`); }
function rm_tree(path) {
    const f = Gio.File.new_for_path(path);
    if (!f.query_exists(null)) return;
    if (f.query_file_type(Gio.FileQueryInfoFlags.NONE, null) === Gio.FileType.DIRECTORY) {
        const en = f.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
        for (let info; (info = en.next_file(null)) !== null;) rm_tree(GLib.build_filenamev([path, info.get_name()]));
        en.close(null);
    }
    f.delete(null);
}
function build_settings(tmp_dir) {
    const xml = 'org.gnome.shell.extensions.shoal.gschema.xml';
    Gio.File.new_for_path(GLib.build_filenamev([REPO_ROOT, 'shell', 'schemas', xml])).copy(
        Gio.File.new_for_path(GLib.build_filenamev([tmp_dir, xml])), Gio.FileCopyFlags.OVERWRITE, null, null);
    assert(Gio.Subprocess.new(['glib-compile-schemas', '--strict', tmp_dir], Gio.SubprocessFlags.NONE)
        .wait_check(null), 'schemas');
    const src = Gio.SettingsSchemaSource.new_from_directory(tmp_dir, Gio.SettingsSchemaSource.get_default(), false);
    const mem = Gio.memory_settings_backend_new();
    const ext = new Gio.Settings({ settings_schema: src.lookup('org.gnome.shell.extensions.shoal', true), backend: mem });
    const sdir = GLib.build_filenamev([tmp_dir, 'shoal@studio2201.github.io', 'schemas']);
    GLib.mkdir_with_parents(sdir, 0o755);
    Gio.File.new_for_path(GLib.build_filenamev([tmp_dir, 'gschemas.compiled'])).copy(
        Gio.File.new_for_path(GLib.build_filenamev([sdir, 'gschemas.compiled'])), Gio.FileCopyFlags.OVERWRITE, null, null);
    const s = new ExtensionSettings(ext);
    assert(color.SUITE_COLOR_TARGETS.length === 5 && color.sync_color_across_suite('#6ad7e1', tmp_dir, mem) === 1 &&
        s.attention_color_rgba() === 'rgba(106, 215, 225, 1)', 'suite sync');
    s.reset_defaults();
    return { ext, s, mem };
}
function verify_settings_and_geometry(s, ext, tmp_dir, mem) {
    assert(s.tray_pos() === 'right' && s.tray_order() === 1 && s.compact_mode() && s.legacy_tray_enabled() &&
        s.icon_size() === 0 && s.icon_opacity() === 255 && s.icon_saturation() === 0 && s.show_tooltips() &&
        s.show_attention_badge() && s.hidden_apps().length === 0 && s.attention_color_rgba() === 'rgba(255, 0, 0, 1)' &&
        TRAY_POSITIONS.length === 3 && MIDDLE_CLICK_ACTIONS.length === 3 && BORDER_PRESETS.length === 4 &&
        color.text_color_for_css('rgb(0,0,0)') === '#ffffff' && color.is_dark_rgba(color.parse_rgba('#000')) &&
        color.format_rgba(color.parse_rgba('#f00')) === 'rgba(255, 0, 0, 1)', 'defaults & color');
    for (const [set, get, val, exp] of [['set_tray_pos', 'tray_pos', 'left', 'left'],
        ['set_tray_pos', 'tray_pos', 'invalid', 'right'], ['set_icon_size', 'icon_size', 99, 48],
        ['set_icon_size', 'icon_size', 8, 16], ['set_icon_opacity', 'icon_opacity', NaN, 255],
        ['set_icon_opacity', 'icon_opacity', 10, 64]]) {
        s[set](val);
        assert(s[get]() === exp, `${set}(${val})`);
    }
    ext.set_uint('icon-size', 32);
    assert(s.icon_size() === 32 && s._cache.get('icon-size') === 32 && icon_style.resolve_panel_box_name('left') === 'left' &&
        icon_style.compute_effective_icon_size(0) === icon_style.DEFAULT_PANEL_ICON_SIZE &&
        icon_style.compute_icon_opacity(999) === 255, 'clamps & cache');
    for (const [fn, a, b] of [['set_icon_saturation', 0.75], ['set_icon_brightness', -0.25], ['set_icon_contrast', 0.5],
        ['set_show_tooltips', false], ['set_show_attention_badge', false], ['set_app_hidden', '  Discord ', true],
        ['set_app_hidden', 'discord', true], ['set_app_hidden', 'Steam', true]]) s[fn](a, b);
    const fx = icon_style.compute_effect_params(s.icon_saturation(), s.icon_brightness(), s.icon_contrast());
    assert(fx.has_desaturate && fx.has_brightness_contrast && fx.desaturate === 0.75 && !s.show_tooltips() &&
        !s.show_attention_badge() && s.is_app_hidden('DISCORD') && s.hidden_apps().length === 2 &&
        icon_style.build_icon_inline_style(24) === 'icon-size: 24px;' && !icon_style.build_icon_inline_style(0) &&
        icon_style.build_icon_inline_style(0, true, '#2ec27e').includes('rgba(46, 194, 126, 1)') &&
        icon_style.build_icon_inline_style(0, true, 'rgba(46, 194, 126, 1)') === 'color: rgba(46, 194, 126, 1);', 'fx');
    s.set_app_hidden('discord', false);
    assert(!s.is_app_hidden('discord') && s.is_app_hidden('steam'), 'unhide app');
    s.reset_defaults();
    assert(s.tray_pos() === 'right' && s.icon_size() === 0 && s.icon_opacity() === 255 &&
        s.show_tooltips() && s.show_attention_badge() && s.hidden_apps().length === 0, 'reset defaults');
    const opened = color.SUITE_GEOMETRY_TARGETS.map(([uuid, sid, wk, rk]) => {
        const sdir = GLib.build_filenamev([tmp_dir, uuid, 'schemas']);
        GLib.mkdir_with_parents(sdir, 0o755);
        GLib.file_set_contents(GLib.build_filenamev([sdir, `${sid}.gschema.xml`]),
            `<?xml version="1.0" encoding="UTF-8"?><schemalist><schema id="${sid}" path="/tmp/${wk}/">` +
            `<key name="${wk}" type="u"><range min="1" max="10"/><default>2</default></key>` +
            `<key name="${rk}" type="i"><range min="0" max="24"/><default>8</default></key></schema></schemalist>`);
        assert(Gio.Subprocess.new(['glib-compile-schemas', sdir], Gio.SubprocessFlags.NONE).wait_check(null), uuid);
        const tsrc = Gio.SettingsSchemaSource.new_from_directory(sdir, Gio.SettingsSchemaSource.get_default(), false);
        return [new Gio.Settings({ settings_schema: tsrc.lookup(sid, true), backend: mem }), wk, rk];
    });
    assert(color.sync_geometry_across_suite(5, 14, tmp_dir, mem) === 4 &&
        opened.every(([gs, wk, rk]) => gs.get_uint(wk) === 5 && gs.get_int(rk) === 14), 'geometry sync');
    assert(color.sync_geometry_across_suite(99, -5, tmp_dir, mem) === 4 &&
        opened.every(([gs, wk, rk]) => gs.get_uint(wk) === 10 && gs.get_int(rk) === 0), 'geometry clamped');
}
function verify_dbus_and_sni_contracts() {
    const p1 = dbus_specs.parse_sni_service('/org/ayatana/NotificationItem/steam', ':1.42');
    const p2 = dbus_specs.parse_sni_service('org.kde.StatusNotifierItem-99-1', ':1.99');
    const rgba = dbus_specs.argb32_to_rgba(new Uint8Array([128, 255, 10, 20, 255, 11, 22, 33, 0, 99, 88, 77]), 3);
    const best_px = dbus_specs.select_best_pixmap([[16, 16, new Uint8Array(1024)],
        [24, 24, new Uint8Array(2304)], [512, 512, new Uint8Array(512 * 512 * 4)]], 512);
    const dm_dict = new GLib.Variant('a{sv}', {
        label: new GLib.Variant('s', 'Settings'), enabled: new GLib.Variant('b', true) }).unpack();
    assert(dbus_specs.WATCHER_XML.includes('org.kde.StatusNotifierWatcher') && p1.bus_name === ':1.42' &&
        dbus_specs.FDO_WATCHER_XML.includes('org.freedesktop.StatusNotifierWatcher') &&
        p1.obj_path === '/org/ayatana/NotificationItem/steam' && p2.obj_path === '/StatusNotifierItem' &&
        rgba[0] === 128 && rgba[1] === 5 && rgba[4] === 11 && rgba[7] === 255 && rgba[8] === 0 && rgba[11] === 0 &&
        best_px?.width === 512 && dbus_specs.unpack_variant(dm_dict.label, '') === 'Settings' &&
        dbus_specs.unpack_variant(dm_dict.enabled, false) && dbus_specs.strip_mnemonic_underscores('E_xit') === 'Exit' &&
        dbus_specs.strip_mnemonic_underscores('_Open foo__bar') === 'Open foo_bar' &&
        dbus_specs.is_valid_dbus_menu_path('/MenuBar') && !dbus_specs.is_valid_dbus_menu_path('/') &&
        !dbus_specs.is_valid_dbus_menu_path('/NO_DBUSMENU') && !dbus_specs.is_valid_dbus_menu_path('') &&
        dbus_specs.is_sni_scan_name('org.freedesktop.StatusNotifierItem-9-1') && !dbus_specs.is_sni_scan_name('org.example') &&
        icon_style.compute_scaled_icon_size(0, 2) === 32 && icon_style.compute_scaled_icon_size(20, 2) === 40, 'dbus specs');
    const st = sni_props.create_initial_item_state();
    assert(sni_props.SNI_IFACES.length === 3 && sni_props.SNI_SIGNAL_NAMES.includes('NewMenu') &&
        sni_props.SNI_SIGNAL_NAMES.includes('NewIconThemePath') && st.status === 'Active' &&
        !('category' in st) && !st.item_is_menu && st.icon_pixmap.length === 0, 'sni init');
    const v = (t, x) => new GLib.Variant(t, x);
    const px_v = v('a(iiay)', [[16, 16, new Uint8Array(1024)]]);
    const dict = v('a{sv}', { Id: v('s', 'nextcloud'), Title: v('s', 'Nextcloud'), Status: v('s', 'NeedsAttention'),
        IconName: v('s', 'nextcloud'), IconPixmap: px_v, Menu: v('o', '/MenuBar'), ItemIsMenu: v('b', true),
        XAyatanaLabel: v('s', '2'), ToolTip: v('(sa(iiay)ss)', ['icon', [], 'Sync', 'Det']) }).unpack();
    assert(sni_props.unpack_str(dict, 'Id') === 'nextcloud' && sni_props.unpack_bool(dict, 'ItemIsMenu') &&
        sni_props.unpack_pixmaps(dict, 'IconPixmap').length === 1 && sni_props.apply_sni_properties(st, dict, ':1.88') === st &&
        st.id === 'nextcloud' && st.status === 'NeedsAttention' && st.tooltip_title === 'Sync' && st.tooltip_body === 'Det' &&
        !st.icon_pixmap.length && sni_props.has_pixmaps(st) && sni_props.resolve_pixmaps(st).length === 1, 'lazy pixmaps');
    sni_props.apply_sni_properties(st, { Status: v('s', 'Passive') }, ':1.88', true);
    assert(st.id === 'nextcloud' && st.icon_name === 'nextcloud' && st.status === 'Passive', 'partial delta');
    sni_props.apply_sni_properties(st, {}, ':1.88');
    assert(st.id === 'nextcloud' && st.title === 'Nextcloud' && st.status === 'Active', 'full snapshot');
    let updates = 0;
    const proxy = new ItemProxy(':1.88', '/StatusNotifierItem', () => (updates += 1), null, false);
    for (const [sig, val] of [['NewStatus', v('(s)', ['NeedsAttention'])], ['XAyatanaNewLabel', v('(ss)', ['7', ''])]]) {
        proxy._on_sni_signal(sig, val);
    }
    proxy._on_properties_changed(v('(sa{sv}as)', ['org.kde.StatusNotifierItem', { IconPixmap: px_v }, []]));
    assert(updates === 3 && proxy.status === 'NeedsAttention' && proxy.label === '7' && proxy._icon_rev === 1, 'proxy sigs');
    proxy._on_sni_signal('NewStatus', v('(s)', ['Active']));
    proxy._on_sni_signal('NewIconThemePath', v('(s)', ['/tmp/theme']));
    proxy._on_sni_signal('NewIcon', null);
    proxy._apply_props({ IconThemePath: v('s', '/tmp/theme') });
    assert(proxy._icon_rev === 3 && proxy.status === 'Active' && proxy.icon_theme_path === '/tmp/theme', 'proxy rev');
    proxy.destroy();
    assert(proxy.icon_pixmap.length === 0 && proxy._icon_pixmap_v === null, 'proxy destroy');
}
function verify_tooltip_and_drawer_logic() {
    const html = '<b>Nextcloud</b><br/>Line 1 &amp; <i>Line 2</i><p>3 &lt; 4 &nbsp; &quot;ok&quot; &#39;hi&#39;</p>';
    assert(icon_style.strip_html_tags('') === '' && icon_style.strip_html_tags('&amp;lt;x&amp;gt;') === '&lt;x&gt;' &&
        icon_style.strip_html_tags(html) === 'Nextcloud\nLine 1 & Line 2\n3 < 4 "ok" \'hi\'' &&
        icon_style.strip_html_tags('CPU < 50% and RAM > 80%') === 'CPU < 50% and RAM > 80%' &&
        icon_style.strip_html_tags('<b>CPU</b> < 50% <!-- c -->') === 'CPU < 50%', 'html strip');
    const c1 = icon_style.format_tooltip_content({ tooltip_title: '<b>Discord</b>', tooltip_body: '<span>2</span>' });
    const c2 = icon_style.format_tooltip_content({ tooltip_body: 'Steam', title: 'Steam', id: 'steam' });
    assert(c1.title === 'Discord' && c1.body === '2' && c1.has_content && c2.title === 'Steam' && !c2.body &&
        icon_style.format_tooltip_content({ id: 'blueman' }).title === 'blueman' &&
        !icon_style.format_tooltip_content({}).has_content, 'tooltip format');
    const mon = { x: 1920, y: 0, width: 1920, height: 1080 };
    const work = { x: 1984, y: 32, width: 1856, height: 1000 };
    for (const [ax, ay, aw, ah, ex, ey, area] of [[2800, 0, 32, 32, 2716, 40, mon], [1922, 0, 24, 32, 1928, 40, mon],
        [3820, 0, 20, 32, 3632, 40, mon], [2500, 1048, 32, 32, 2416, 992, mon],
        [1950, 0, 32, 32, 1992, 40, work], [2500, 1000, 32, 32, 2416, 944, work]]) {
        const pt = icon_style.clamp_tooltip_coords({ x: ax, y: ay, width: aw, height: ah }, { width: 200, height: 48 }, area);
        assert(pt.x === ex && pt.y === ey, `clamp ${ax},${ay}`);
    }
    assert(icon_style.drawer_expands_right('center') && icon_style.drawer_expands_right('left') &&
        !icon_style.drawer_expands_right('right'), 'drawer direction');
    const hidden = ['discord', 'Nextcloud'];
    assert(icon_style.normalize_drawer_key(' Telegram ', 'T', ':1.1') === 'telegram' &&
        icon_style.normalize_drawer_key('', 'My', ':1.1') === 'my' &&
        icon_style.normalize_drawer_key('', '', ':1.1') === ':1.1' && icon_style.is_drawer_key_hidden('Discord', hidden) &&
        !icon_style.compute_icon_visibility('Passive', 'steam', hidden, true) &&
        icon_style.compute_icon_visibility('Active', 'steam', hidden, false) &&
        !icon_style.compute_icon_visibility('Active', 'discord', hidden, false) &&
        icon_style.compute_icon_visibility('NeedsAttention', 'discord', hidden, true), 'drawer visibility');
    const live = [{ id: 'steam', status: 'NeedsAttention' }, { id: 'Discord', status: 'Active' },
        { id: 'nextcloud', status: 'NeedsAttention' }, { id: 'idle', status: 'Passive' }];
    const ds = [[['idle'], false, true, false], [['discord'], false, true, false], [hidden, false, true, false],
        [hidden, true, true, false], [hidden, false, false, false], [hidden, false, true, true],
        [hidden, true, true, true]].map(([h, ex, b, er]) => icon_style.compute_drawer_state(live, h, ex, b, er));
    assert(!ds[0].visible && ds[1].visible && !ds[1].show_badge && ds[2].visible && ds[2].hidden_count === 2 &&
        ds[2].show_badge && ds[2].icon_name === 'pan-start-symbolic' && ds[3].expanded && !ds[3].show_badge &&
        ds[3].icon_name === 'pan-end-symbolic' && !ds[4].show_badge && ds[5].icon_name === 'pan-end-symbolic' &&
        ds[6].icon_name === 'pan-start-symbolic', 'drawer state');
}
function assert_labels_rendered(w, Gtk) {
    if (!w) return;
    if (w instanceof Gtk.Label) {
        const txt = w.get_text() || '';
        assert(!txt.includes('&amp;') && (!w.get_visible() || txt.trim().length > 0), `Bad Gtk.Label: ${txt}`);
    }
    for (let c = w.get_first_child?.(); c; c = c.get_next_sibling?.()) assert_labels_rendered(c, Gtk);
}

async function verify_gtk_contract(ext_settings, s) {
    const [Gtk, Adw] = await Promise.all(['gi://Gtk?version=4.0', 'gi://Adw?version=1']
        .map((u) => import(u).then((m) => m.default))).catch(() => [null, null]);
    if (!Gtk || !Adw || !Gtk.init_check()) return;
    Adw.init();
    const sigs = [];
    const { build_tray_page } = await import('../shell/ui/settings/tray_page.js');
    const { build_icons_page } = await import('../shell/ui/settings/icons_page.js');
    const roots = [build_about_page(), build_tray_page(ext_settings, s, sigs), build_icons_page(ext_settings, s, sigs)];
    assert(roots[0].get_title() === 'About & Support', 'GTK4 pages');
    const gres = '/usr/share/gnome-shell/org.gnome.Shell.Extensions.src.gresource';
    if (Gio.File.new_for_path(gres).query_exists(null)) {
        try {
            Gio.resources_register(Gio.Resource.load(gres));
            const { default: ShoalPreferences } = await import('../shell/prefs.js');
            const prefs = Object.create(ShoalPreferences.prototype);
            const win = new Adw.PreferencesWindow();
            prefs.getSettings = () => ext_settings;
            prefs.fillPreferencesWindow(win);
            roots.push(win);
        } catch (e) { if (!String(e).includes('Typelib file for namespace')) throw e; }
    }
    for (const root of roots) assert_labels_rendered(root, Gtk);
    for (const [obj, sig] of sigs) obj.disconnect(sig);
}
function verify_watcher_bus() {
    const regs = [];
    const bus = new WatcherBus((b, p, o) => regs.push([b, p, o]), () => []);
    const inv = { get_sender: () => ':1.42', return_value: () => {}, return_dbus_error: () => {} };
    for (const a of ['org.kde.StatusNotifierItem-99-1', 'org.kde.StatusNotifierItem-99-2',
        '/StatusNotifierItem']) bus.RegisterStatusNotifierItemAsync([a], inv);
    bus.destroy();
    assert(regs.length === 3 && regs[0][2] === null && regs[2][0] === ':1.42' && regs[2][2] === ':1.42', 'WatcherBus');
}
async function verify_icon_resolver_live(tmp_dir) {
    const mod = await import('../shell/tray/icon_resolver.js').catch(() => null);
    if (!mod) return;
    const p = { icon_name: 'shoal-live-ic', attention_icon_name: '', icon_theme_path: tmp_dir,
        icon_pixmap: [], attention_icon_pixmap: [], _icon_rev: 0 };
    const r1 = mod.resolve_proxy_icon(p, 16, 1, false, '');
    const fp = GLib.build_filenamev([tmp_dir, 'shoal-live-ic.png']);
    GLib.file_set_contents(fp, 'PNG');
    assert(r1?.gicon instanceof Gio.ThemedIcon && mod.resolve_proxy_icon(p, 16, 1, false, r1.key) === null, 'neg cache');
    p._icon_rev = 1;
    const r2 = mod.resolve_proxy_icon(p, 16, 1, false, r1.key);
    mod.clear_icon_path_cache();
    assert(r2?.gicon instanceof Gio.FileIcon &&
        mod.resolve_proxy_icon(p, 16, 1, false, r2.key)?.key !== r2.key, 'NewIcon & theme gen');
}
async function verify_behavioral_and_gtk_suite() {
    const tmp_dir = GLib.dir_make_tmp('shoal-verify-XXXXXX');
    try {
        const { ext, s, mem } = build_settings(tmp_dir);
        verify_settings_and_geometry(s, ext, tmp_dir, mem);
        verify_dbus_and_sni_contracts();
        verify_tooltip_and_drawer_logic();
        verify_watcher_bus();
        await verify_icon_resolver_live(tmp_dir);
        s.set_app_hidden('discord&co', true);
        await verify_gtk_contract(ext, s);
        s.destroy();
    } finally { rm_tree(tmp_dir); }
}
await verify_behavioral_and_gtk_suite();
print('OK: the headless behavioural suite passed.');
