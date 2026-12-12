// SPDX-License-Identifier: GPL-3.0-or-later
// Async StatusNotifierItem D-Bus client (ItemProxy) managing properties, signals, and actions.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import { unpack_variant } from '../../core/tray/dbus_specs.js';
import {
    SNI_IFACES,
    SNI_SIGNAL_NAMES,
    apply_sni_properties,
    create_initial_item_state,
} from '../../core/tray/sni_properties.js';

export class ItemProxy {
    constructor(bus_name, obj_path, on_update, on_invalid = null) {
        this.bus_name = bus_name;
        this.obj_path = obj_path;
        this.key = `${bus_name}${obj_path}`;
        this.on_update = on_update;
        this.on_invalid = on_invalid;
        this.iface_name = 'org.kde.StatusNotifierItem';
        this._iface_idx = 0;
        this._ayatana_label_supported = null;
        this.cancellable = new Gio.Cancellable();
        this._sub_ids = [];
        this._refresh_timer = 0;
        this._has_loaded = false;
        this._icon_rev = 0;

        Object.assign(this, create_initial_item_state());

        this._subscribe_signals();
        this.refresh_properties();
    }

    _subscribe_signals() {
        const conn = Gio.DBus.session;
        for (const sig of SNI_SIGNAL_NAMES) {
            const id = conn.signal_subscribe(
                this.bus_name, null, sig, this.obj_path, null,
                Gio.DBusSignalFlags.NONE, () => this._schedule_refresh(),
            );
            this._sub_ids.push(id);
        }
        const prop_id = conn.signal_subscribe(
            this.bus_name, 'org.freedesktop.DBus.Properties', 'PropertiesChanged',
            this.obj_path, null, Gio.DBusSignalFlags.NONE, () => this._schedule_refresh(),
        );
        this._sub_ids.push(prop_id);
    }

    _schedule_refresh() {
        if (this._refresh_timer !== 0 || !this.cancellable || this.cancellable.is_cancelled()) return;
        this._refresh_timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 40, () => {
            this._refresh_timer = 0;
            this.refresh_properties();
            return GLib.SOURCE_REMOVE;
        });
        GLib.Source.set_name_by_id(this._refresh_timer, '[shoal] sni-refresh');
    }

    refresh_properties(iface_idx = this._iface_idx) {
        if (!this.cancellable || this.cancellable.is_cancelled()) return;
        const candidate = SNI_IFACES[iface_idx] || SNI_IFACES[0];
        Gio.DBus.session.call(
            this.bus_name, this.obj_path, 'org.freedesktop.DBus.Properties', 'GetAll',
            new GLib.Variant('(s)', [candidate]), new GLib.VariantType('(a{sv})'),
            Gio.DBusCallFlags.NO_AUTO_START, 2500, this.cancellable,
            (conn, res) => {
                if (!this.cancellable || this.cancellable.is_cancelled()) return;
                try {
                    const [dict] = conn.call_finish(res).unpack();
                    const props = dict.deep_unpack();
                    if (!this._has_loaded && Object.keys(props).length === 0 &&
                        iface_idx + 1 < SNI_IFACES.length) {
                        this.refresh_properties(iface_idx + 1);
                        return;
                    }
                    this.iface_name = candidate;
                    this._iface_idx = iface_idx;
                    this._has_loaded = true;
                    this._apply_props(props);
                    if (candidate === 'org.kde.StatusNotifierItem' &&
                        !('XAyatanaLabel' in props) &&
                        this._ayatana_label_supported !== false) {
                        this._fetch_ayatana_label();
                    }
                } catch (err) {
                    if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) return;
                    if (!this._has_loaded && iface_idx + 1 < SNI_IFACES.length) {
                        this.refresh_properties(iface_idx + 1);
                    } else if (!this._has_loaded && typeof this.on_invalid === 'function') {
                        console.debug('[shoal] SNI GetAll failed:', this.key, err);
                        this.on_invalid();
                    }
                }
            },
        );
    }

    _fetch_ayatana_label() {
        if (!this.cancellable || this.cancellable.is_cancelled()) return;
        Gio.DBus.session.call(
            this.bus_name, this.obj_path, 'org.freedesktop.DBus.Properties', 'Get',
            new GLib.Variant('(ss)', ['org.ayatana.StatusNotifierItem', 'XAyatanaLabel']),
            new GLib.VariantType('(v)'), Gio.DBusCallFlags.NO_AUTO_START, 1500, this.cancellable,
            (conn, res) => {
                if (!this.cancellable || this.cancellable.is_cancelled()) return;
                try {
                    const [val] = conn.call_finish(res).unpack();
                    const lbl = unpack_variant(val, '');
                    this._ayatana_label_supported = true;
                    if (typeof lbl === 'string' && lbl !== this.label) {
                        this.label = lbl;
                        if (typeof this.on_update === 'function') this.on_update(this);
                    }
                } catch (err) {
                    if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) return;
                    console.debug('[shoal] XAyatanaLabel unavailable:', err?.message ?? err);
                    this._ayatana_label_supported = false;
                }
            },
        );
    }

    _apply_props(props) {
        this._icon_rev += 1;
        apply_sni_properties(this, props, this.bus_name);
        if (typeof this.on_update === 'function') this.on_update(this);
    }

    call_action(method, params_variant, on_error = null) {
        if (!this.cancellable || this.cancellable.is_cancelled()) return;
        Gio.DBus.session.call(
            this.bus_name, this.obj_path, this.iface_name, method,
            params_variant, null, Gio.DBusCallFlags.NO_AUTO_START, 1500, this.cancellable,
            (conn, res) => {
                if (!this.cancellable || this.cancellable.is_cancelled()) return;
                try {
                    conn.call_finish(res);
                } catch (err) {
                    if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) return;
                    console.debug('[shoal] SNI action failed:', method, err);
                    if (typeof on_error === 'function') on_error();
                }
            },
        );
    }

    activate(x = 0, y = 0, on_fallback = null) {
        this.call_action('Activate', new GLib.Variant('(ii)', [Math.round(x), Math.round(y)]), on_fallback);
    }

    secondary_activate(x = 0, y = 0) {
        const ts = Math.floor(GLib.get_monotonic_time() / 1000) >>> 0;
        const coords = new GLib.Variant('(ii)', [Math.round(x), Math.round(y)]);
        this.call_action('SecondaryActivate', coords, () => {
            this.call_action('XAyatanaSecondaryActivate', new GLib.Variant('(u)', [ts]));
        });
    }

    context_menu(x = 0, y = 0) {
        this.call_action('ContextMenu', new GLib.Variant('(ii)', [Math.round(x), Math.round(y)]));
    }

    scroll(delta, orientation = 'vertical') {
        const d = Math.round(Number(delta) || 0);
        if (d === 0) return;
        this.call_action('Scroll', new GLib.Variant('(is)', [d, orientation]));
    }

    destroy() {
        if (this._refresh_timer !== 0) {
            GLib.Source.remove(this._refresh_timer);
            this._refresh_timer = 0;
        }
        if (this.cancellable) {
            this.cancellable.cancel();
            this.cancellable = null;
        }
        for (const id of this._sub_ids) {
            try {
                Gio.DBus.session.signal_unsubscribe(id);
            } catch (_e) {
                /* signal subscription already removed during bus teardown */
            }
        }
        this._sub_ids.length = 0;
        this.on_update = null;
        this.on_invalid = null;
    }
}
