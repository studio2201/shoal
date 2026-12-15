// SPDX-License-Identifier: GPL-3.0-or-later
// Headless behavioural test suite: the extension logic must keep working.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import * as dbus_specs from '../core/tray/dbus_specs.js';
import * as sp from '../core/tray/service_parsers.js';
import * as sni_props from '../core/tray/sni_properties.js';
import * as stc from '../core/tray/syncthing_client.js';
import * as icon_style from '../core/ui/icon_style.js';
import * as color from '../shell/ui/settings/color.js';
import { DEFAULT_WATCHED_UNITS, ExtensionSettings, MIDDLE_CLICK_ACTIONS, TRAY_POSITIONS } from
    '../core/ui/settings/gsettings.js';
import { BORDER_PRESETS, build_about_page } from '../shell/ui/settings/prefs_pages.js';
import { ItemProxy } from '../shell/tray/item_proxy.js';
import { WatcherBus } from '../shell/tray/watcher_bus.js';
const REPO_ROOT = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_path();
const SERVICE_PROPS = ['show_syncthing_indicator', 'show_sysupdate_indicator', 'show_tailscale_indicator',
    'show_podman_indicator', 'show_systemd_indicator', 'show_caffeine_indicator', 'show_openclaw_indicator',
    'show_tile_in_tray'];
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
    const xml = 'org.gnome.shell.extensions.tray.gschema.xml';
    const cp = (a, b) => Gio.File.new_for_path(a).copy(Gio.File.new_for_path(b), Gio.FileCopyFlags.OVERWRITE, null, null);
    cp(GLib.build_filenamev([REPO_ROOT, 'shell', 'schemas', xml]), GLib.build_filenamev([tmp_dir, xml]));
    assert(Gio.Subprocess.new(['glib-compile-schemas', '--strict', tmp_dir], Gio.SubprocessFlags.NONE).wait_check(null), 'sch');
    const src = Gio.SettingsSchemaSource.new_from_directory(tmp_dir, Gio.SettingsSchemaSource.get_default(), false);
    const mem = Gio.memory_settings_backend_new();
    const ext = new Gio.Settings({ settings_schema: src.lookup('org.gnome.shell.extensions.tray', true), backend: mem });
    const sdir = GLib.build_filenamev([tmp_dir, 'tray@studio2201.github.io', 'schemas']);
    GLib.mkdir_with_parents(sdir, 0o755);
    cp(GLib.build_filenamev([tmp_dir, 'gschemas.compiled']), GLib.build_filenamev([sdir, 'gschemas.compiled']));
    const s = new ExtensionSettings(ext);
    const synced = color.sync_color_across_suite('#6ad7e1', tmp_dir, mem);
    assert(color.SUITE_COLOR_TARGETS.length === 5 && synced === 1 &&
        s.attention_color_rgba() === 'rgba(106, 215, 225, 1)', 'sync');
    s.reset_defaults();
    return { ext, s, mem };
}
function verify_settings_and_geometry(s, ext, tmp_dir, mem) {
    assert(s.tray_pos() === 'right' && s.tray_order() === 1 && s.compact_mode() && s.legacy_tray_enabled() &&
        SERVICE_PROPS.every((p) => !s[p]()) && s.watched_systemd_units().length === DEFAULT_WATCHED_UNITS.length &&
        s.icon_size() === 0 && s.icon_opacity() === 255 && s.show_tooltips() && s.show_attention_badge() &&
        s.hidden_apps().length === 0 && s.attention_color_rgba() === 'rgba(255, 0, 0, 1)' && TRAY_POSITIONS.length === 3 &&
        MIDDLE_CLICK_ACTIONS.length === 3 && BORDER_PRESETS.length === 4 && color.is_dark_rgba(color.parse_rgba('#000')) &&
        color.text_color_for_css('rgb(0,0,0)') === '#ffffff' &&
        color.format_rgba(color.parse_rgba('#f00')) === 'rgba(255, 0, 0, 1)', 'defaults & color');
    for (const [set, get, val, exp] of [['set_tray_pos', 'tray_pos', 'left', 'left'],
        ['set_tray_pos', 'tray_pos', 'invalid', 'right'], ['set_icon_size', 'icon_size', 99, 48],
        ['set_icon_size', 'icon_size', 8, 16], ['set_icon_opacity', 'icon_opacity', NaN, 255],
        ['set_icon_opacity', 'icon_opacity', 10, 64]]) assert((s[set](val), s[get]() === exp), `${set}(${val})`);
    ext.set_uint('icon-size', 32);
    assert(s.icon_size() === 32 && s._cache.get('icon-size') === 32 && icon_style.resolve_panel_box_name('left') === 'left' &&
        icon_style.compute_effective_icon_size(0) === icon_style.DEFAULT_PANEL_ICON_SIZE &&
        icon_style.compute_icon_opacity(999) === 255, 'clamps & cache');
    for (const p of SERVICE_PROPS) s[`set_${p}`](true);
    s.set_watched_systemd_units(['nginx', 'bad / unit', 'nginx.service', 'docker.socket']);
    assert(SERVICE_PROPS.every((p) => s[p]()) &&
        s.watched_systemd_units().join(',') === 'nginx.service,docker.socket', 'service toggles & watched units');
    for (const [fn, a, b] of [['set_icon_saturation', 0.75], ['set_icon_brightness', -0.25],
        ['set_icon_contrast', 0.5], ['set_show_tooltips', false], ['set_show_attention_badge', false],
        ['set_app_hidden', '  Discord ', true], ['set_app_hidden', 'discord', true],
        ['set_app_hidden', 'Steam', true]]) s[fn](a, b);
    const fx = icon_style.compute_effect_params(s.icon_saturation(), s.icon_brightness(), s.icon_contrast());
    assert(fx.has_desaturate && fx.has_brightness_contrast && fx.desaturate === 0.75 && !s.show_tooltips() &&
        !s.show_attention_badge() && s.is_app_hidden('DISCORD') && s.hidden_apps().length === 2 &&
        icon_style.build_icon_inline_style(24) === 'icon-size: 24px;' && !icon_style.build_icon_inline_style(0) &&
        icon_style.build_icon_inline_style(0, true, 'rgba(46, 194, 126, 1)') === 'color: rgba(46, 194, 126, 1);', 'fx');
    s.set_app_hidden('discord', false);
    assert(!s.is_app_hidden('discord') && s.is_app_hidden('steam'), 'unhide app');
    s.reset_defaults();
    assert(s.tray_pos() === 'right' && SERVICE_PROPS.every((p) => !s[p]()) &&
        s.watched_systemd_units().join(',') === DEFAULT_WATCHED_UNITS.join(',') && s.show_tooltips() &&
        s.show_attention_badge() && s.hidden_apps().length === 0, 'reset defaults');
    const opened = color.SUITE_GEOMETRY_TARGETS.map(([uuid, sid, wk, rk]) => {
        const sdir = GLib.build_filenamev([tmp_dir, uuid, 'schemas']);
        GLib.mkdir_with_parents(sdir, 0o755);
        GLib.file_set_contents(GLib.build_filenamev([sdir, `${sid}.gschema.xml`]),
            `<?xml version="1.0" encoding="UTF-8"?><schemalist><schema id="${sid}" path="/tmp/${wk}/"><key name="${wk}" ` +
            `type="u"><range min="1" max="10"/><default>2</default></key><key name="${rk}" type="i"><range min="0" ` +
            `max="24"/><default>8</default></key></schema></schemalist>`);
        assert(Gio.Subprocess.new(['glib-compile-schemas', sdir], Gio.SubprocessFlags.NONE).wait_check(null), uuid);
        const tsrc = Gio.SettingsSchemaSource.new_from_directory(sdir, Gio.SettingsSchemaSource.get_default(), false);
        return [new Gio.Settings({ settings_schema: tsrc.lookup(sid, true), backend: mem }), wk, rk];
    });
    assert(color.sync_geometry_across_suite(5, 14, tmp_dir, mem) === 4 && opened.every(([gs, wk, rk]) =>
        gs.get_uint(wk) === 5 && gs.get_int(rk) === 14) && color.sync_geometry_across_suite(99, -5, tmp_dir, mem) === 4 &&
        opened.every(([gs, wk, rk]) => gs.get_uint(wk) === 10 && gs.get_int(rk) === 0), 'geometry sync');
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
        dbus_specs.is_valid_dbus_menu_path('/MenuBar') && !dbus_specs.is_valid_dbus_menu_path('/') &&
        dbus_specs.is_sni_scan_name('org.freedesktop.StatusNotifierItem-9-1') && !dbus_specs.is_sni_scan_name('org.example') &&
        icon_style.compute_scaled_icon_size(0, 2) === 32 && icon_style.compute_scaled_icon_size(20, 2) === 40, 'dbus specs');
    const v = (t, x) => new GLib.Variant(t, x);
    const px_v = v('a(iiay)', [[16, 16, new Uint8Array(1024)]]);
    const st = sni_props.create_initial_item_state();
    const dict = v('a{sv}', { Id: v('s', 'nextcloud'), Title: v('s', 'Nextcloud'), Status: v('s', 'NeedsAttention'),
        IconName: v('s', 'nextcloud'), IconPixmap: px_v, Menu: v('o', '/MenuBar'), ItemIsMenu: v('b', true),
        XAyatanaLabel: v('s', '2'), ToolTip: v('(sa(iiay)ss)', ['icon', [], 'Sync', 'Det']) }).unpack();
    assert(sni_props.SNI_IFACES.length === 3 && sni_props.SNI_SIGNAL_NAMES.includes('NewMenu') &&
        sni_props.apply_sni_properties(st, dict, ':1.88') === st && st.status === 'NeedsAttention' &&
        st.tooltip_title === 'Sync' && sni_props.has_pixmaps(st) && sni_props.resolve_pixmaps(st).length === 1, 'sni');
    let updates = 0;
    const proxy = new ItemProxy(':1.88', '/StatusNotifierItem', () => (updates += 1), null, false);
    for (const [sn, sv] of [['NewStatus', v('(s)', ['NeedsAttention'])],
        ['XAyatanaNewLabel', v('(ss)', ['7', ''])]]) proxy._on_sni_signal(sn, sv);
    proxy._on_properties_changed(v('(sa{sv}as)', ['org.kde.StatusNotifierItem', { IconPixmap: px_v }, []]));
    assert(updates === 3 && proxy.status === 'NeedsAttention' && proxy.label === '7' && proxy._icon_rev === 1, 'proxy');
    proxy.destroy();
    assert(proxy.icon_pixmap.length === 0 && proxy._icon_pixmap_v === null, 'proxy destroy');
}
function verify_tooltip_and_services() {
    const c1 = icon_style.format_tooltip_content({ tooltip_title: '<b>Discord</b>', tooltip_body: '<span>2</span>' });
    assert(icon_style.strip_html_tags('<b>CPU</b> < 50% <!-- c -->') === 'CPU < 50%' && c1.title === 'Discord' &&
        c1.body === '2' && icon_style.clamp_tooltip_coords({ x: 2800, y: 0, width: 32, height: 32 },
        { width: 200, height: 48 }, { x: 1920, y: 0, width: 1920, height: 1080 }).x === 2716, 'tooltip');
    const hidden = ['discord', 'Nextcloud'];
    const items = [{ id: 'steam', status: 'NeedsAttention' }, { id: 'Discord', status: 'Active' },
        { id: 'nextcloud', status: 'NeedsAttention' }];
    const cds = (ex, er) => icon_style.compute_drawer_state(items, hidden, ex, true, er);
    const [ds, dcr, dr, dl] = [cds(false, false), cds(false, true), cds(true, true), cds(true, false)];
    assert(ds.visible && ds.hidden_count === 2 && ds.show_badge && ds.icon_name === 'pan-start-symbolic' &&
        dcr.icon_name === 'pan-end-symbolic' && dr.icon_name === 'pan-start-symbolic' &&
        dl.icon_name === 'pan-end-symbolic' && icon_style.compute_center_spacer_width(80, 1920, 200, 120) === 80 &&
        icon_style.compute_center_spacer_width(900, 1000, 200, 300) === 92, 'drawer & center spacer');
    const cfg = stc.parse_syncthing_config('<configuration><folder id="def" label="Sync" path="~/Sync"/>' +
        '<gui enabled="true" tls="true"><address>0.0.0.0:8384</address><apikey>key-123</apikey></gui></configuration>');
    const on = stc.summarize_syncthing_state(true, { connections: { a: { connected: true }, b: { connected: false } } },
        { errors: [] }, cfg.folders);
    const sy = stc.summarize_syncthing_state(true, { connections: {} }, {}, [], { completion: 42, needItems: 2 });
    const [off, attn] = [stc.summarize_syncthing_state(false, null, null, cfg.folders), stc.summarize_syncthing_state(true,
        { connections: {} }, { errors: [{ message: 'disk full' }] }, [])];
    assert(cfg?.enabled && cfg.base_url === 'https://127.0.0.1:8384' && on.title.includes('Online (1/2 devices)') &&
        !off.syncing && !off.needs_attention && off.title.includes('Offline') && attn.needs_attention && sy.syncing &&
        sy.state === 'syncing' && sy.title.includes('42%') && stc.is_syncthing_syncing({ completion: 100 }, true) &&
        stc.extract_syncthing_total_bytes({ total: { inBytesTotal: 3, outBytesTotal: 4 } }) === 7 &&
        attn.body.includes('disk full') && stc.build_syncthing_url(cfg, '/scan') === 'https://127.0.0.1:8384/scan' &&
        stc.expand_home_path('~/Sync', '/home/a') === '/home/a/Sync' && !stc.parse_syncthing_config('<gui/>'), 'syncthing');
    const oc = stc.parse_openclaw_health('{"status":"ok","summary":"Clean","checks":[{"name":"CPU","status":"ok"}]}');
    const st = stc.parse_openclaw_shell_state('{"state":"attention","active_tasks":0,"dashboard_url":"https://h.ts.net/oc",' +
        '"last_reply":"**Hello** `world`","attention":[{"id":"1","kind":"approval","title":"Approve","body":"ssh box"}]}');
    const s = stc.summarize_openclaw_state;
    const [o0, oa, ow, oi, od] = [s(false, st, oc), s(true, st, oc), s(true, { ...st, attention: [], active_tasks: 1 }),
        s(true, { ...st, attention: [] }, oc), s(true, null, stc.parse_openclaw_health('{"status":"critical"}'))];
    assert(o0.needs_attention && oa.needs_attention && oa.title.includes('Needs Approval (1)') && ow.state === 'working' &&
        !oi.needs_attention && oi.last_reply === 'Hello world' && oi.dashboard_url === 'https://h.ts.net/oc' && od.degraded &&
        !stc.parse_openclaw_shell_state('{bad') && ['javascript:x', 'https://evil.com/x'].every((u) =>
            stc.normalize_openclaw_url(u).endsWith(':18789/')) && !stc.normalize_openclaw_url('http://evil.com/', '', true) &&
        stc.normalize_openclaw_url('https://openclaw.clownhouse.io/', '', true).includes('clownhouse.io'), 'openclaw');
    const [r1, r2] = ['HTTP/1.0 200 OK\r\nContent-Type: application/json\r\n\r\n{"ok":true}',
        'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nhi\r\n1\r\n!\r\n0\r\n\r\n'].map(sp.decode_http_response);
    const [su_up, su_ok] = [sp.summarize_sysupdate_state('47.0', '48.0', ['d']), sp.summarize_sysupdate_state('48.0', '', [])];
    assert(r1.status === 200 && r1.body === '{"ok":true}' && r2.status === 200 && r2.body === 'hi!' && su_up.needs_attention &&
        su_up.title.includes('48.0') && !su_ok.needs_attention && su_ok.title.includes('48.0'), 'http/su');
    const ts = sp.parse_tailscale_status({ BackendState: 'Running', CurrentTailnet: { Name: 'example.ts.net' },
        Self: { HostName: 'box', DNSName: 'box.ts.net.', TailscaleIPs: ['100.64.0.1'] },
        Peer: { b: { HostName: 'z', TailscaleIPs: ['100.64.0.2'], Online: false },
            a: { HostName: 'alpha', TailscaleIPs: ['100.64.0.3'], Online: true, ExitNode: true } } });
    const [ts_tip, pod_off] = [sp.format_tailscale_tooltip(ts), sp.parse_podman_containers([], false)];
    const pod = sp.parse_podman_containers([{ Id: 'abcdef123456', Names: ['/web'], State: 'running' },
        { Id: '111122223333', Names: ['db'], State: 'exited' }], true);
    const sd_ok = sp.summarize_systemd_units([{ unit: 'sshd.service', scope: 'system', active_state: 'active' }]);
    const sd_bad = sp.summarize_systemd_units([{ unit: 'syncthing.service', scope: 'user', active_state: 'failed' }]);
    assert(ts.connected && ts.self_ip === '100.64.0.1' && ts.peers[0].name === 'alpha' && ts.exit_node === 'alpha' &&
        ts_tip.body.includes('1/2 peers online') && pod.sock_up && pod.running === 1 && !pod_off.sock_up &&
        sp.normalize_unit_name(' nginx ') === 'nginx.service' && !sp.normalize_unit_name('a/b') &&
        !sd_ok.needs_attention && sd_bad.needs_attention && sd_bad.failed_count === 1, 'tailscale/podman/systemd');
}
function check_labels(w, Gtk, needle = '') {
    if (!w) return false;
    let found = false;
    if (w instanceof Gtk.Label) {
        const txt = w.get_text() || '';
        assert(!txt.includes('&amp;') && (!w.get_visible() || txt.trim().length > 0), `Bad Gtk.Label: ${txt}`);
        if (needle && txt === needle) found = true;
    }
    for (let c = w.get_first_child?.(); c; c = c.get_next_sibling?.()) found = check_labels(c, Gtk, needle) || found;
    return found;
}
async function verify_gtk_and_watcher(ext_settings, s, tmp_dir) {
    const regs = [];
    const bus = new WatcherBus((b, p, o) => regs.push([b, p, o]), () => []);
    const inv = { get_sender: () => ':1.42', return_value: () => {}, return_dbus_error: () => {} };
    for (const a of ['org.kde.StatusNotifierItem-99-1', 'org.kde.StatusNotifierItem-99-2',
        '/StatusNotifierItem']) bus.RegisterStatusNotifierItemAsync([a], inv);
    bus.destroy();
    assert(regs.length === 3 && regs[0][2] === null && regs[2][0] === ':1.42' && regs[2][2] === ':1.42', 'WatcherBus');
    const mod = await import('../shell/tray/icon_resolver.js').catch(() => null);
    if (mod) {
        const p = { icon_name: 'tray-live-ic', attention_icon_name: '', icon_theme_path: tmp_dir,
            icon_pixmap: [], attention_icon_pixmap: [], _icon_rev: 0 };
        const r1 = mod.resolve_proxy_icon(p, 16, 1, false, '');
        GLib.file_set_contents(GLib.build_filenamev([tmp_dir, 'tray-live-ic.png']), 'PNG');
        assert(r1?.gicon instanceof Gio.ThemedIcon && !mod.resolve_proxy_icon(p, 16, 1, false, r1.key), 'neg cache');
        p._icon_rev = 1;
        mod.clear_icon_path_cache();
        assert(mod.resolve_proxy_icon(p, 16, 1, false, r1.key)?.gicon instanceof Gio.FileIcon, 'rev');
    }
    const [Gtk, Adw] = await Promise.all(['gi://Gtk?version=4.0', 'gi://Adw?version=1']
        .map((u) => import(u).then((m) => m.default))).catch(() => [null, null]);
    if (!Gtk || !Adw || !Gtk.init_check()) return;
    Adw.init();
    const sigs = [];
    const [{ build_tray_page }, { build_icons_page }, { build_services_page }] = await Promise.all([
        import('../shell/ui/settings/tray_page.js'), import('../shell/ui/settings/icons_page.js'),
        import('../shell/ui/settings/services_page.js')]);
    const roots = [build_about_page(), build_tray_page(ext_settings, s, sigs),
        build_icons_page(ext_settings, s, sigs), build_services_page(ext_settings, s, sigs)];
    assert(roots[0].get_title() === 'About & Support' && roots[3].get_title() === 'Services', 'GTK4 pages');
    const gres = '/usr/share/gnome-shell/org.gnome.Shell.Extensions.src.gresource';
    if (Gio.File.new_for_path(gres).query_exists(null)) try {
        Gio.resources_register(Gio.Resource.load(gres));
        const { default: TrayPreferences } = await import('../shell/prefs.js');
        const win = new Adw.PreferencesWindow();
        Object.assign(Object.create(TrayPreferences.prototype),
            { getSettings: () => ext_settings }).fillPreferencesWindow(win);
        roots.push(win);
    } catch (e) { if (!String(e).includes('Typelib file for namespace')) throw e; }
    const s_labels = ['Show Syncthing Indicator', 'OpenClaw Connection', 'Gateway Health URL', 'Watched Systemd Units'];
    assert(s_labels.every((lbl) => check_labels(roots[3], Gtk, lbl)), 'Services labels missing');
    for (const root of roots) check_labels(root, Gtk);
    for (const [obj, sig] of sigs) obj.disconnect(sig);
}
const tmp_dir = GLib.dir_make_tmp('tray-verify-XXXXXX');
const { ext, s, mem } = build_settings(tmp_dir);
verify_settings_and_geometry(s, ext, tmp_dir, mem);
verify_dbus_and_sni_contracts();
verify_tooltip_and_services();
s.set_app_hidden('discord&co', true);
await verify_gtk_and_watcher(ext, s, tmp_dir);
s.destroy();
rm_tree(tmp_dir);
print('OK: the headless behavioural suite passed.');
