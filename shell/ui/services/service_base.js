// SPDX-License-Identifier: GPL-3.0-or-later
// Shared top-bar service indicator wrapper and async UNIX-socket / D-Bus helpers.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { build_http_request, decode_chunks_utf8, decode_http_response } from '../../../core/tray/service_parsers.js';
import { compute_icon_visibility, resolve_panel_box_name } from '../../../core/ui/icon_style.js';
import { apply_indicator_visuals, create_indicator_stack, set_drawer_actor_visible } from '../../tray/icon_resolver.js';
import { disconnect_signal } from '../../tray/menu_builder.js';
const MAX_UNIX_BYTES = 1048576;
export function add_menu_item(target, label, cb, reactive = true) {
    const item = new PopupMenu.PopupMenuItem(label, { reactive });
    if (cb) item.connect('activate', cb);
    target.addMenuItem(item);
    return item;
}
function read_stream_bytes_async(stream, cancel, chunks, total_bytes, done) {
    if (cancel?.is_cancelled() || total_bytes >= MAX_UNIX_BYTES) return done(chunks);
    return stream.read_bytes_async(8192, GLib.PRIORITY_DEFAULT, cancel, (_s, res) => {
        if (cancel?.is_cancelled()) return done(null);
        try {
            const bytes = stream.read_bytes_finish(res);
            if (!bytes || bytes.get_size() === 0) return done(chunks);
            chunks.push(bytes.get_data());
            return read_stream_bytes_async(stream, cancel, chunks, total_bytes + bytes.get_size(), done);
        } catch (_err) {
            return done(null);
        }
    });
}

function try_or(fn, fallback = null) {
    try { return fn(); }
    catch (_err) { return fallback; }
}
function http_unix_promise(socket_path, method, req_path, host, body_json, cancel) {
    return new Promise((resolve) => {
        if (!socket_path || cancel?.is_cancelled()) return resolve(null);
        const client = new Gio.SocketClient();
        client.set_timeout(5);
        client.connect_async(new Gio.UnixSocketAddress({ path: socket_path }), cancel, (_c, res) => {
            if (cancel?.is_cancelled()) return resolve(null);
            const conn = try_or(() => client.connect_finish(res));
            if (!conn) return resolve(null);
            const close = (val) => {
                conn.close_async(GLib.PRIORITY_DEFAULT, null, null);
                resolve(val);
            };
            const req = build_http_request(method, req_path, host, body_json);
            conn.get_output_stream().write_all_async(req, GLib.PRIORITY_DEFAULT, cancel, (out, wres) => {
                if (cancel?.is_cancelled() || !try_or(() => out.write_all_finish(wres))) return close(null);
                return read_stream_bytes_async(conn.get_input_stream(), cancel, [], 0, (chunks) => (
                    !chunks || cancel?.is_cancelled()
                        ? close(null)
                        : close(decode_http_response(decode_chunks_utf8(chunks)))
                ));
            });
        });
    });
}
export function http_unix_async(socket_path, method, req_path, host, body_json, cancel, cb) {
    const promise = http_unix_promise(socket_path, method, req_path, host, body_json, cancel);
    if (cb) promise.then(cb);
    return cb ? null : promise;
}
export function dbus_call_async(bus_type, dest, path, iface, method, params, cancel, cb) {
    const promise = new Promise((resolve) => {
        if (cancel?.is_cancelled()) return resolve([null, null]);
        const conn = bus_type === Gio.BusType.SYSTEM ? Gio.DBus.system : Gio.DBus.session;
        const flags = bus_type === Gio.BusType.SYSTEM
            ? Gio.DBusCallFlags.ALLOW_INTERACTIVE_AUTHORIZATION
            : Gio.DBusCallFlags.NONE;
        conn.call(dest, path, iface, method, params ?? null, null, flags, -1, cancel, (c, res) => {
            if (cancel?.is_cancelled()) return resolve([null, null]);
            try { return resolve([c.call_finish(res), null]); }
            catch (err) { return resolve([null, err]); }
        });
    });
    if (cb) promise.then(([res, err]) => cb(res, err));
    return cb ? null : promise;
}

export function systemd_unit_action_async(is_system, unit, verb, cancel, cb) {
    const bus = is_system ? Gio.BusType.SYSTEM : Gio.BusType.SESSION;
    return dbus_call_async(bus, 'org.freedesktop.systemd1', '/org/freedesktop/systemd1',
        'org.freedesktop.systemd1.Manager', verb, new GLib.Variant('(ss)', [unit, 'replace']), cancel, cb);
}
export class ServiceButton {
    constructor(settings, extension, opts, extras = {}) {
        Object.assign(this, {
            _settings: settings, _extension: extension, _opts: opts, _summary: opts.default_summary,
            _tooltip: extras.tooltip ?? null, _drawer: extras.drawer ?? null, _summary_sig: '',
            _on_state_changed: extras.on_state_changed ?? null, _destroyed: false,
            _fx_state: { desat: null, bc: null },
        });
        this._button = this._icon = this._attn_dot = this._cancel = null;
        this._poll_id = this._evt_id = this._menu_id = this._pressed_btn = 0;
    }
    get active() { return Boolean(this._button && !this._destroyed); }
    get container() { return this._button?.container ?? null; }
    get button_actor() { return this._button; }
    get icon_actor() { return this._icon; }
    get cancel() { return this._cancel; }
    get summary() { return this._summary; }
    get_drawer_key() { return this._opts.drawer_key; }
    sync_icon_size() { this.apply_visual_style(); }
    get_drawer_item() {
        const status = this._summary.needs_attention ? 'NeedsAttention' : 'Active';
        return { status, drawer_key: this._opts.drawer_key, id: this._opts.drawer_key, title: this._opts.title, bus_name: '' };
    }
    sync_enabled() {
        if (this._destroyed || !this._settings) return;
        if (this._opts.is_enabled(this._settings)) this._init_runtime();
        else this._teardown_runtime();
    }
    _init_runtime() {
        if (this._button || this._destroyed) return;
        const btn = new PanelMenu.Button(0.5, this._opts.title, false);
        btn._clickGesture?.set_enabled(false);
        btn.add_style_class_name('shoal-indicator');
        const icon_file = Gio.File.new_for_path(`${this._extension.path}/icons/${this._opts.icon_file}`);
        const ui = create_indicator_stack(this._opts.fallback_icon, new Gio.FileIcon({ file: icon_file }));
        this._icon = ui.icon;
        this._attn_dot = ui.attn_dot;
        btn.add_child(ui.box);
        try {
            const box = resolve_panel_box_name(this._settings.tray_pos());
            Main.panel.addToStatusArea(this._opts.area_id, btn, this._settings.tray_order(), box);
        } catch (err) {
            console.warn(`[shoal] ${this._opts.title} addToStatusArea failed:`, err);
            btn.destroy();
            this._icon = this._attn_dot = null;
            return;
        }
        this._button = btn;
        btn.should_be_visible = () => this.should_be_visible();
        this._cancel = new Gio.Cancellable();
        this._evt_id = btn.connect('captured-event', (_a, ev) => this._on_button_event(ev));
        this._menu_id = btn.menu.connect('open-state-changed', (_m, open) => {
            if (!open) return;
            this._tooltip?.hide(this._button);
            this._opts.on_menu_open?.(this._button.menu);
        });
        this.apply_visual_style();
        this.sync_visibility();
        this._opts.on_menu_open?.(btn.menu);
        this._opts.on_init?.();
    }
    _teardown_runtime() {
        this.cancel_poll();
        this._opts.on_teardown?.();
        this._cancel?.cancel();
        this._tooltip?.hide(this._button);
        disconnect_signal(this._button, this._evt_id);
        disconnect_signal(this._button?.menu, this._menu_id);
        this._evt_id = this._menu_id = this._pressed_btn = 0;
        if (this._button) this._button._destroyed = true;
        for (const a of [this._button?.container, this._button]) a?.remove_all_transitions();
        this._button?.destroy();
        this._button = this._icon = this._attn_dot = this._cancel = null;
        this._fx_state = { desat: null, bc: null };
        this._summary = this._opts.default_summary;
        this._summary_sig = '';
    }
    _on_button_event(event) {
        const et = event.type();
        const tip = () => ({ title: this._summary.title, tooltip_body: this._summary.body });
        if (et === Clutter.EventType.ENTER) this._tooltip?.schedule_show(this._button, tip);
        else if (et === Clutter.EventType.LEAVE || et === Clutter.EventType.TOUCH_CANCEL) {
            this._pressed_btn = 0;
            this._tooltip?.hide(this._button);
        }
        else if (et === Clutter.EventType.BUTTON_PRESS || et === Clutter.EventType.TOUCH_BEGIN) {
            this._tooltip?.hide(this._button);
            const b = et === Clutter.EventType.BUTTON_PRESS ? event.get_button() : 1;
            const cb = b === 1 ? this._opts.on_primary_click : (b === 2 ? this._opts.on_middle_click : null);
            if (cb) return (this._pressed_btn = b, Clutter.EVENT_STOP);
            if (b === 1 || b === 3) {
                this._button?.menu?.toggle();
                return Clutter.EVENT_STOP;
            }
        } else if (et === Clutter.EventType.BUTTON_RELEASE || et === Clutter.EventType.TOUCH_END) {
            const b = et === Clutter.EventType.BUTTON_RELEASE ? event.get_button() : 1;
            const cb = b === 1 ? this._opts.on_primary_click : (b === 2 ? this._opts.on_middle_click : null);
            if (cb && this._pressed_btn === b) {
                this._pressed_btn = 0;
                cb();
                return Clutter.EVENT_STOP;
            }
            this._pressed_btn = 0;
        } else if (et === Clutter.EventType.KEY_PRESS && this._opts.on_primary_click) {
            const k = event.get_key_symbol();
            if (k === Clutter.KEY_Return || k === Clutter.KEY_KP_Enter || k === Clutter.KEY_space) {
                this._opts.on_primary_click();
                return Clutter.EVENT_STOP;
            }
        }
        return Clutter.EVENT_PROPAGATE;
    }
    should_be_visible() {
        if (this._destroyed || !this._button || !this._settings) return false;
        const st = this._summary.needs_attention ? 'NeedsAttention' : 'Active';
        return compute_icon_visibility(st, this._opts.drawer_key,
            this._settings.hidden_apps(), Boolean(this._drawer?.expanded));
    }
    sync_visibility() {
        if (!this._button || !this._settings || this._destroyed) return;
        const next = this.should_be_visible();
        const prev = Boolean(this._button.visible);
        set_drawer_actor_visible(this._button, next);
        if (!next) this._tooltip?.hide(this._button);
        if (prev !== next) this._on_state_changed?.();
    }
    apply_visual_style() {
        if (!this._button || !this._icon || !this._settings || this._destroyed) return;
        const is_attn = Boolean(this._summary.needs_attention);
        this._button.accessible_name = this._summary.title || this._opts.title;
        apply_indicator_visuals(this._button, this._icon, this._attn_dot, this._fx_state, this._settings, is_attn);
    }
    cancel_poll() {
        if (this._poll_id) GLib.Source.remove(this._poll_id);
        this._poll_id = 0;
    }
    schedule_poll(delay_ms, fn) {
        this.cancel_poll();
        if (this._destroyed || !this._button) return;
        this._poll_id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay_ms, () => {
            this._poll_id = 0;
            if (!this._destroyed && this._button && this._cancel && !this._cancel.is_cancelled()) fn(this._cancel);
            return GLib.SOURCE_REMOVE;
        });
        GLib.Source.set_name_by_id(this._poll_id, `[shoal] ${this._opts.poll_name || this._opts.drawer_key}`);
    }
    set_summary(summary) {
        if (this._destroyed || !this._button) return;
        const prev = this._summary;
        const sig = `${summary.needs_attention}:${summary.title}:${summary.body}`;
        const attn_changed = Boolean(prev.needs_attention) !== Boolean(summary.needs_attention);
        this._summary = summary;
        if (this._summary_sig === sig) return;
        this._summary_sig = sig;
        this.apply_visual_style();
        this.sync_visibility();
        this._tooltip?.update_for_actor(this._button, () => ({ title: summary.title, tooltip_body: summary.body }));
        if (attn_changed) this._on_state_changed?.();
    }
    destroy() {
        if (this._destroyed) return;
        this._destroyed = true;
        this._teardown_runtime();
        this._settings = this._extension = this._tooltip = this._drawer = this._on_state_changed = null;
    }
}
