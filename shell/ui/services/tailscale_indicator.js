// SPDX-License-Identifier: GPL-3.0-or-later
// Tailscale VPN and OpenClaw top-bar indicators with local UNIX-socket bridges.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Soup from 'gi://Soup';
import St from 'gi://St';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { format_tailscale_tooltip, parse_tailscale_status } from '../../../core/tray/service_parsers.js';
import * as stc from '../../../core/tray/syncthing_client.js';
import { append_tray_menu_items, disconnect_signal, launch_uri_async } from '../../tray/menu_builder.js';
import { ServiceButton, add_menu_item, http_unix_async, systemd_unit_action_async } from './service_base.js';
import { create_openclaw_popover, sync_openclaw_popover } from './syncthing_indicator.js';
import { WrappedIndicator } from './systemd_caffeine.js';

const TS_SOCKET = '/run/tailscale/tailscaled.sock';
const TS_HOST = 'local-tailscaled.sock';
const oc_health_url = (base) => `${String(base || 'http://127.0.0.1:18789/').replace(/\/+$/, '')}/health`;
const BRIDGE_HOST = 'openclaw-tray-bridge';
const DECODER = new TextDecoder('utf-8');
const oc_path = (...parts) => GLib.build_filenamev([GLib.get_home_dir(), '.openclaw', ...parts]);
const BRIDGE_SOCK = oc_path('state', 'tray-bridge.sock');
const state_dot = (s) => (s.state === 'offline' ? '✕' : (s.state === 'attention' || s.degraded ? '▲' : '●'));
function copy_clipboard(text) {
    if (text) St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, String(text));
}
function safe_json(raw) {
    if (!raw) return null;
    try {
        return JSON.parse(raw);
    } catch (_err) {
        return null;
    }
}
export class TailscaleIndicator extends WrappedIndicator {
    constructor(settings, extension, extras = {}) {
        super(settings, extension);
        this._status = parse_tailscale_status(null);
        this._btn = new ServiceButton(settings, extension, {
            drawer_key: 'tailscale', area_id: 'tray-tailscale', title: 'Tailscale',
            icon_file: 'tray-tailscale-symbolic.svg', fallback_icon: 'network-vpn-symbolic',
            default_summary: { ...format_tailscale_tooltip(null), needs_attention: false },
            is_enabled: (s) => s.show_tailscale_indicator(),
            on_init: () => this._poll(this._btn.cancel),
            on_teardown: () => (this._status = parse_tailscale_status(null)),
            on_middle_click: () => copy_clipboard(this._status.self_ip),
            on_menu_open: (menu) => this._rebuild_menu(menu),
        }, extras);
    }
    async _poll(cancel) {
        if (!cancel || cancel.is_cancelled() || this._destroyed || !this._btn.active) return;
        const resp = await http_unix_async(TS_SOCKET, 'GET', '/localapi/v0/status', TS_HOST, null, cancel);
        if (cancel.is_cancelled() || this._destroyed || !this._btn.active) return;
        const ok = resp && resp.status >= 200 && resp.status < 300;
        this._status = parse_tailscale_status(ok ? safe_json(resp.body) : null);
        const tip = format_tailscale_tooltip(this._status);
        this._btn.set_summary({ ...tip, needs_attention: this._status.state === 'NeedsLogin' });
        this._btn.schedule_poll(this._status.connected ? 10000 : 30000, (c) => this._poll(c));
    }
    async _toggle_running(want_running) {
        const cancel = this._btn.cancel;
        if (!cancel || cancel.is_cancelled() || this._destroyed) return;
        await http_unix_async(TS_SOCKET, 'PATCH', '/localapi/v0/prefs', TS_HOST,
            { WantRunning: Boolean(want_running), WantRunningSet: true }, cancel);
        if (!cancel.is_cancelled() && !this._destroyed && this._btn.active) this._btn.schedule_poll(1000, (c) => this._poll(c));
    }
    _rebuild_menu(menu) {
        if (!menu || this._destroyed) return;
        menu.removeAll();
        const st = this._status;
        add_menu_item(menu, format_tailscale_tooltip(st).title, null, false);
        if (st.self_ip) {
            const lbl = st.dns_name ? `${st.self_ip} · ${st.dns_name} (Copy IP)` : `${st.self_ip} (Copy IP)`;
            add_menu_item(menu, lbl, () => copy_clipboard(st.self_ip));
        }
        if (st.tailnet) add_menu_item(menu, `Tailnet: ${st.tailnet}`, null, false);
        if (st.exit_node) add_menu_item(menu, `Exit Node: ${st.exit_node}`, null, false);
        const peers_sub = new PopupMenu.PopupSubMenuMenuItem(`Peers (${st.peers.length})`);
        if (st.peers.length === 0) add_menu_item(peers_sub.menu, 'No peers discovered', null, false);
        for (const p of st.peers) {
            const lbl = `${p.online ? '●' : '○'} ${p.name}${p.ip ? ` · ${p.ip}` : ''}`;
            add_menu_item(peers_sub.menu, lbl, () => copy_clipboard(p.ip || p.dns_name));
        }
        menu.addMenuItem(peers_sub);
        add_menu_item(menu, 'Refresh Status', () => this._poll(this._btn.cancel));
        if (st.state !== 'offline') {
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            add_menu_item(menu, st.connected ? 'Disconnect' : 'Connect', () => this._toggle_running(!st.connected));
        }
        append_tray_menu_items(menu, this._extension, this._settings, 'tailscale', true);
    }
}
export class OpenClawIndicator extends WrappedIndicator {
    constructor(settings, extension, extras = {}) {
        super(settings, extension);
        this._session = this._ws_mon = this._ui = null;
        this._ws_mon_id = this._cfg_id = 0;
        this._btn = new ServiceButton(settings, extension, {
            drawer_key: 'openclaw', area_id: 'tray-openclaw', title: 'OpenClaw',
            icon_file: 'tray-openclaw-symbolic.svg', fallback_icon: 'utilities-system-monitor-symbolic',
            default_summary: stc.summarize_openclaw_state(false, null, null, { gateway_url: settings.openclaw_gateway_url() }),
            is_enabled: (s) => s.show_openclaw_indicator(),
            on_init: () => this._start(), on_teardown: () => this._stop(),
            on_primary_click: () => this._toggle_popover(),
            on_middle_click: () => this._open_dashboard(), on_menu_open: (menu) => this._rebuild_menu(menu),
        }, extras);
    }
    _start() {
        this._session = new Soup.Session({ timeout: 5 });
        const actor = this._btn.button_actor;
        if (actor) {
            this._ui = create_openclaw_popover(actor, () => this._submit_entry(), () => this._open_dashboard());
            this._ui.pop.connect('open-state-changed',
                (_m, o) => (o && !this._destroyed ? this._ui?.entry?.grab_key_focus() : null));
        }
        try {
            this._ws_mon = Gio.File.new_for_path(oc_path('workspace')).monitor_directory(Gio.FileMonitorFlags.NONE, null);
            this._ws_mon_id = this._ws_mon.connect('changed', (_m, f) => {
                const n = f?.get_basename();
                if ((n === 'shell-state.json' || n === 'health-status.json') && !this._destroyed && this._btn.active) {
                    this._btn.schedule_poll(250, (c) => this._poll(c));
                }
            });
        } catch (_err) { this._ws_mon = null; }
        this._cfg_id = this._settings.ext.connect('changed', (_gs, k) => (k?.startsWith('openclaw-') && !this._destroyed &&
            this._btn.active ? this._btn.schedule_poll(150, (c) => this._poll(c)) : null));
        this._poll(this._btn.cancel);
    }
    _stop() {
        disconnect_signal(this._settings?.ext, this._cfg_id);
        disconnect_signal(this._ws_mon, this._ws_mon_id);
        disconnect_signal(this._ui?.entry?.clutter_text, this._ui?.entry_id || 0);
        this._ws_mon_id = this._cfg_id = 0;
        this._ws_mon?.cancel();
        this._session?.abort();
        if (this._ui?.pop) { this._ui.mgr?.removeMenu(this._ui.pop); this._ui.pop.destroy(); }
        this._ui = this._ws_mon = this._session = null;
    }
    _toggle_popover() {
        if (!this._ui?.pop || this._destroyed) return;
        this._btn.button_actor?.menu?.close();
        this._sync_popover();
        this._ui.pop.toggle();
    }
    _sync_popover() { if (!this._destroyed) sync_openclaw_popover(this._ui, this._btn.summary, state_dot(this._btn.summary)); }
    async _submit_entry() {
        const text = (this._ui?.entry?.get_text() || '').trim();
        if (!text || this._destroyed || this._submitting) return;
        this._submitting = true;
        this._ui.foot_lbl.style_class = 'tray-oc-ok';
        this._ui.foot_lbl.set_text('● Sending…');
        const resp = await http_unix_async(BRIDGE_SOCK, 'POST', '/message', BRIDGE_HOST, { text }, this._btn.cancel);
        this._submitting = false;
        if (this._destroyed || !this._ui) return;
        if (resp && resp.status >= 200 && resp.status < 300) {
            this._ui.entry.set_text('');
            this._ui.pop.close();
            this._btn.schedule_poll(300, (c) => this._poll(c));
        } else {
            this._ui.foot_lbl.style_class = 'tray-oc-err';
            this._ui.foot_lbl.set_text('✕ Bridge unavailable');
        }
    }
    _probe_gateway(cancel) {
        return new Promise((resolve) => {
            const u = oc_health_url(this._settings.openclaw_gateway_url());
            const msg = !cancel?.is_cancelled() && !this._destroyed ? Soup.Message.new('GET', u) : null;
            if (!this._session || !msg) return resolve(false);
            return this._session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, cancel, (sess, res) => {
                if (cancel.is_cancelled() || this._destroyed) return resolve(false);
                try {
                    const bytes = sess.send_and_read_finish(res);
                    const ok = msg.get_status() >= 200 && msg.get_status() < 300 && bytes;
                    return resolve(Boolean(ok && safe_json(DECODER.decode(bytes.get_data()))?.ok === true));
                } catch (_err) {
                    return resolve(false);
                }
            });
        });
    }
    _read_oc_json(parts, parser, cancel) {
        return new Promise((resolve) => {
            if (!cancel || cancel.is_cancelled() || this._destroyed) return resolve(null);
            Gio.File.new_for_path(oc_path(...parts)).load_contents_async(cancel, (file, res) => {
                if (cancel.is_cancelled() || this._destroyed) return resolve(null);
                try {
                    const [ok, bytes] = file.load_contents_finish(res);
                    return resolve(ok && bytes ? parser(DECODER.decode(bytes)) : null);
                } catch (_err) {
                    return resolve(null);
                }
            });
        });
    }
    async _poll(cancel) {
        if (!cancel || cancel.is_cancelled() || this._destroyed || !this._btn.active) return;
        const [up, shell_state, health] = await Promise.all([
            this._probe_gateway(cancel),
            this._read_oc_json(['workspace', 'shell-state.json'], stc.parse_openclaw_shell_state, cancel),
            this._read_oc_json(['workspace', 'health-status.json'], stc.parse_openclaw_health, cancel),
        ]);
        if (cancel.is_cancelled() || this._destroyed || !this._btn.active) return;
        const s = this._settings;
        const cfg = { gateway_url: s.openclaw_gateway_url(), dashboard_url: s.openclaw_dashboard_url() };
        this._btn.set_summary(stc.summarize_openclaw_state(up, shell_state, health, cfg));
        this._sync_popover();
        this._btn.schedule_poll(up ? 30000 : 5000, (c) => this._poll(c));
    }
    async _dismiss_attention() {
        if (this._destroyed) return;
        await http_unix_async(BRIDGE_SOCK, 'POST', '/dismiss', BRIDGE_HOST, {}, this._btn.cancel);
        if (!this._destroyed && this._btn.active) this._btn.schedule_poll(150, (c) => this._poll(c));
    }
    _service_action(verb) {
        const cancel = this._btn.cancel;
        if (!cancel || cancel.is_cancelled() || this._destroyed) return;
        systemd_unit_action_async(false, this._settings.openclaw_service_unit(), verb, cancel, () => {
            if (!cancel.is_cancelled() && this._btn.active) this._btn.schedule_poll(1500, (c) => this._poll(c));
        });
    }
    _rebuild_menu(menu) {
        if (!menu || this._destroyed) return;
        this._ui?.pop?.close();
        menu.removeAll();
        const s = this._btn.summary;
        add_menu_item(menu, `${state_dot(s)} ${s.title}`, null, false);
        if (s.attention.length > 0) {
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            for (const a of s.attention.slice(0, 5)) {
                add_menu_item(menu, a.body ? `▲ ${a.title}: ${a.body}` : `▲ ${a.title}`, () => this._open_dashboard());
            }
            add_menu_item(menu, 'Dismiss All', () => this._dismiss_attention());
        }
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        add_menu_item(menu, 'Open OpenClaw', () => this._open_dashboard());
        const sys_sub = new PopupMenu.PopupSubMenuMenuItem(`System & Health (${s.degraded ? 'Degraded' : 'OK'})`);
        for (const c of s.checks) {
            const g = c.status === 'critical' ? '✕' : (c.status === 'warn' ? '▲' : '●');
            add_menu_item(sys_sub.menu, c.detail ? `${g} ${c.name} · ${c.detail}` : `${g} ${c.name}`, null, false);
        }
        if (s.state !== 'offline') add_menu_item(sys_sub.menu, 'Restart OpenClaw', () => this._service_action('RestartUnit'));
        menu.addMenuItem(sys_sub);
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        if (s.state !== 'offline') add_menu_item(menu, 'Stop OpenClaw', () => this._service_action('StopUnit'));
        else add_menu_item(menu, 'Start OpenClaw', () => this._service_action('StartUnit'));
        append_tray_menu_items(menu, this._extension, this._settings, 'openclaw', true);
    }
    _open_dashboard() {
        this._ui?.pop?.close();
        if (this._btn.summary.attention.length > 0) this._dismiss_attention();
        launch_uri_async(this._btn.summary.dashboard_url, this._btn.cancel);
    }
}
