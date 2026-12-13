// SPDX-License-Identifier: GPL-3.0-or-later
// Optional Tailscale VPN top-bar indicator polling tailscaled LocalAPI over UNIX socket.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Soup from 'gi://Soup';
import St from 'gi://St';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { format_tailscale_tooltip, parse_tailscale_status } from '../../../core/tray/service_parsers.js';
import { parse_openclaw_health, summarize_openclaw_state } from '../../../core/tray/syncthing_client.js';
import { append_shoal_menu_items, launch_uri_async } from '../../tray/menu_builder.js';
import { ServiceButton, add_menu_item, http_unix_async, systemd_unit_action_async } from './service_base.js';

const OPENCLAW_URL = 'http://127.0.0.1:18789';
const OPENCLAW_HEALTH = `${OPENCLAW_URL}/health`;
const OPENCLAW_DECODER = new TextDecoder('utf-8');

const TS_SOCKET = '/run/tailscale/tailscaled.sock';
const TS_HOST = 'local-tailscaled.sock';

function copy_clipboard(text) {
    if (!text) return;
    St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, String(text));
}

export class TailscaleIndicator {
    constructor(settings, extension, extras = {}) {
        this._settings = settings;
        this._extension = extension;
        this._status = parse_tailscale_status(null);
        this._destroyed = false;
        this._btn = new ServiceButton(settings, extension, {
            drawer_key: 'tailscale',
            area_id: 'shoal-tailscale',
            title: 'Tailscale',
            icon_file: 'shoal-tailscale-symbolic.svg',
            fallback_icon: 'network-vpn-symbolic',
            default_summary: { ...format_tailscale_tooltip(null), needs_attention: false },
            is_enabled: (s) => s.show_tailscale_indicator(),
            on_init: () => this._poll(this._btn.cancel),
            on_teardown: () => {
                this._status = parse_tailscale_status(null);
            },
            on_menu_open: (menu) => this._rebuild_menu(menu),
        }, extras);
    }

    get active() { return this._btn.active; }
    get container() { return this._btn.container; }
    get button_actor() { return this._btn.button_actor; }
    get_drawer_key() { return this._btn.get_drawer_key(); }
    sync_icon_size() { this._btn.sync_icon_size(); }
    get_drawer_item() { return this._btn.get_drawer_item(); }
    sync_enabled() { this._btn.sync_enabled(); }
    sync_visibility(animate = false) { this._btn.sync_visibility(animate); }
    apply_visual_style() { this._btn.apply_visual_style(); }

    async _poll(cancel) {
        if (!cancel || cancel.is_cancelled() || this._destroyed || !this._btn.active) return;
        const resp = await http_unix_async(TS_SOCKET, 'GET', '/localapi/v0/status', TS_HOST, null, cancel);
        if (cancel.is_cancelled() || this._destroyed || !this._btn.active) return;
        let json = null;
        if (resp && resp.status >= 200 && resp.status < 300 && resp.body) {
            try {
                json = JSON.parse(resp.body);
            } catch (_err) {
                json = null;
            }
        }
        this._status = parse_tailscale_status(json);
        const tip = format_tailscale_tooltip(this._status);
        const needs_attention = this._status.state === 'NeedsLogin';
        this._btn.set_summary({ ...tip, needs_attention });
        this._btn.schedule_poll(this._status.connected ? 10000 : 30000, (c) => this._poll(c));
    }

    async _toggle_running(want_running) {
        const cancel = this._btn.cancel;
        if (!cancel || cancel.is_cancelled() || this._destroyed) return;
        await http_unix_async(
            TS_SOCKET, 'PATCH', '/localapi/v0/prefs', TS_HOST,
            { WantRunning: Boolean(want_running), WantRunningSet: true }, cancel,
        );
        if (!cancel.is_cancelled() && !this._destroyed && this._btn.active) {
            this._btn.schedule_poll(1000, (c) => this._poll(c));
        }
    }

    _rebuild_menu(menu) {
        if (!menu || this._destroyed) return;
        menu.removeAll();
        const st = this._status;
        const tip = format_tailscale_tooltip(st);
        add_menu_item(menu, tip.title, null, false);
        if (st.self_ip) {
            const label = st.dns_name ? `${st.self_ip} · ${st.dns_name} (Copy IP)` : `${st.self_ip} (Copy IP)`;
            add_menu_item(menu, label, () => copy_clipboard(st.self_ip));
        }
        if (st.tailnet) add_menu_item(menu, `Tailnet: ${st.tailnet}`, null, false);
        if (st.exit_node) add_menu_item(menu, `Exit Node: ${st.exit_node}`, null, false);
        const peers_sub = new PopupMenu.PopupSubMenuMenuItem(`Peers (${st.peers.length})`);
        if (st.peers.length === 0) add_menu_item(peers_sub.menu, 'No peers discovered', null, false);
        for (const p of st.peers) {
            const dot = p.online ? '●' : '○';
            const lbl = p.ip ? `${dot} ${p.name} · ${p.ip}` : `${dot} ${p.name}`;
            add_menu_item(peers_sub.menu, lbl, () => copy_clipboard(p.ip || p.dns_name));
        }
        menu.addMenuItem(peers_sub);
        if (st.state !== 'offline') {
            add_menu_item(menu, st.connected ? 'Disconnect' : 'Connect', () => this._toggle_running(!st.connected));
        }
        add_menu_item(menu, 'Refresh Status', () => this._poll(this._btn.cancel));
        append_shoal_menu_items(menu, this._extension, this._settings, 'tailscale', true);
    }

    destroy() {
        if (this._destroyed) return;
        this._destroyed = true;
        this._btn.destroy();
        this._settings = this._extension = null;
    }
}

export class OpenClawIndicator {
    constructor(settings, extension, extras = {}) {
        this._settings = settings;
        this._extension = extension;
        this._session = null;
        this._destroyed = false;
        this._btn = new ServiceButton(settings, extension, {
            drawer_key: 'openclaw',
            area_id: 'shoal-openclaw',
            title: 'OpenClaw',
            icon_file: 'shoal-openclaw-symbolic.svg',
            fallback_icon: 'utilities-system-monitor-symbolic',
            default_summary: summarize_openclaw_state(false, null),
            is_enabled: (s) => s.show_openclaw_indicator(),
            on_init: () => {
                this._session = new Soup.Session({ timeout: 5 });
                this._poll(this._btn.cancel);
            },
            on_teardown: () => {
                this._session?.abort();
                this._session = null;
            },
            on_menu_open: (menu) => this._rebuild_menu(menu),
        }, extras);
    }

    get active() { return this._btn.active; }
    get container() { return this._btn.container; }
    get button_actor() { return this._btn.button_actor; }
    get_drawer_key() { return this._btn.get_drawer_key(); }
    sync_icon_size() { this._btn.sync_icon_size(); }
    get_drawer_item() { return this._btn.get_drawer_item(); }
    sync_enabled() { this._btn.sync_enabled(); }
    sync_visibility(animate = false) { this._btn.sync_visibility(animate); }
    apply_visual_style() { this._btn.apply_visual_style(); }

    _probe_gateway(cancel) {
        return new Promise((resolve) => {
            if (!this._session || !cancel || cancel.is_cancelled() || this._destroyed) return resolve(false);
            const msg = Soup.Message.new('GET', OPENCLAW_HEALTH);
            if (!msg) return resolve(false);
            return this._session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, cancel, (sess, res) => {
                if (cancel.is_cancelled() || this._destroyed) return resolve(false);
                try {
                    const bytes = sess.send_and_read_finish(res);
                    const st = msg.get_status();
                    if (st < 200 || st >= 300 || !bytes) return resolve(false);
                    const data = JSON.parse(OPENCLAW_DECODER.decode(bytes.get_data()) || '{}');
                    return resolve(Boolean(data?.ok === true));
                } catch (_err) {
                    return resolve(false);
                }
            });
        });
    }

    _read_health_file(cancel) {
        return new Promise((resolve) => {
            if (!cancel || cancel.is_cancelled() || this._destroyed) return resolve(null);
            const path = GLib.build_filenamev([GLib.get_home_dir(), '.openclaw', 'workspace', 'health-status.json']);
            Gio.File.new_for_path(path).load_contents_async(cancel, (file, res) => {
                if (cancel.is_cancelled() || this._destroyed) return resolve(null);
                try {
                    const [ok, bytes] = file.load_contents_finish(res);
                    return resolve(ok && bytes ? parse_openclaw_health(OPENCLAW_DECODER.decode(bytes)) : null);
                } catch (_err) {
                    return resolve(null);
                }
            });
        });
    }

    async _poll(cancel) {
        if (!cancel || cancel.is_cancelled() || this._destroyed || !this._btn.active) return;
        const [up, health] = await Promise.all([this._probe_gateway(cancel), this._read_health_file(cancel)]);
        if (cancel.is_cancelled() || this._destroyed || !this._btn.active) return;
        this._btn.set_summary(summarize_openclaw_state(up, health));
        this._btn.schedule_poll(up ? 30000 : 60000, (c) => this._poll(c));
    }

    _service_action(verb) {
        const cancel = this._btn.cancel;
        if (!cancel || cancel.is_cancelled() || this._destroyed) return;
        systemd_unit_action_async(false, 'openclaw-gateway.service', verb, cancel, () => {
            if (!cancel.is_cancelled() && !this._destroyed && this._btn.active) {
                this._btn.schedule_poll(1500, (c) => this._poll(c));
            }
        });
    }

    _rebuild_menu(menu) {
        if (!menu || this._destroyed) return;
        menu.removeAll();
        const s = this._btn.summary;
        add_menu_item(menu, s.title, null, false);
        if (s.body) add_menu_item(menu, s.body, null, false);
        if (s.model) add_menu_item(menu, `Model: ${s.model}`, null, false);
        if (s.updated_at) add_menu_item(menu, `Updated: ${s.updated_at}`, null, false);
        if (s.checks.length > 0) {
            const sub = new PopupMenu.PopupSubMenuMenuItem(`Health Checks (${s.checks.length})`);
            for (const c of s.checks) {
                const glyph = c.status === 'critical' ? '✕' : (c.status === 'warn' ? '▲' : '●');
                const lbl = c.detail ? `${glyph} ${c.name} · ${c.detail}` : `${glyph} ${c.name} (${c.status})`;
                add_menu_item(sub.menu, lbl, null, false);
            }
            menu.addMenuItem(sub);
        }
        add_menu_item(menu, 'Open OpenClaw Dashboard', () => launch_uri_async(`${OPENCLAW_URL}/`, this._btn.cancel));
        add_menu_item(menu, 'Refresh Status', () => this._poll(this._btn.cancel));
        if (s.state !== 'offline') {
            add_menu_item(menu, 'Restart OpenClaw', () => this._service_action('RestartUnit'));
            add_menu_item(menu, 'Stop OpenClaw', () => this._service_action('StopUnit'));
        } else {
            add_menu_item(menu, 'Start OpenClaw', () => this._service_action('StartUnit'));
        }
        append_shoal_menu_items(menu, this._extension, this._settings, 'openclaw', true);
    }

    destroy() {
        if (this._destroyed) return;
        this._destroyed = true;
        this._btn.destroy();
        this._settings = this._extension = null;
    }
}
