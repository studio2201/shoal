// SPDX-License-Identifier: GPL-3.0-or-later
// D-Bus WatcherBus server and async ListNames scanner for StatusNotifierWatcher.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import { FDO_WATCHER_XML, WATCHER_XML, parse_sni_service } from '../../core/tray/dbus_specs.js';

const WATCHER_PATH = '/StatusNotifierWatcher';
const WATCHER_NAMES = Object.freeze([
    'org.kde.StatusNotifierWatcher',
    'org.freedesktop.StatusNotifierWatcher',
]);
const MAX_SCAN_NAMES = 256;

export class WatcherBus {
    constructor(on_register, get_items) {
        this._on_register = on_register;
        this._get_items = get_items;
        this.cancellable = new Gio.Cancellable();
        this._owned_names = [];
        this._active_names = new Set();
        this.dbus_impl = null;
        this.fdo_dbus_impl = null;
    }

    export_service() {
        try {
            this.dbus_impl = Gio.DBusExportedObject.wrapJSObject(WATCHER_XML, this);
            this.dbus_impl.export(Gio.DBus.session, WATCHER_PATH);
            this.fdo_dbus_impl = Gio.DBusExportedObject.wrapJSObject(FDO_WATCHER_XML, this);
            this.fdo_dbus_impl.export(Gio.DBus.session, WATCHER_PATH);
        } catch (err) {
            console.warn('[shoal] WatcherBus D-Bus export failed:', err);
            for (const imp of [this.dbus_impl, this.fdo_dbus_impl]) {
                try {
                    imp?.unexport();
                } catch (unexport_err) {
                    console.debug('[shoal] WatcherBus unexport cleanup failed:', unexport_err);
                }
            }
            this.dbus_impl = null;
            this.fdo_dbus_impl = null;
            return;
        }
        const flags = Gio.BusNameOwnerFlags.ALLOW_REPLACEMENT | Gio.BusNameOwnerFlags.REPLACE;
        for (const bus_name of WATCHER_NAMES) {
            const id = Gio.bus_own_name_on_connection(
                Gio.DBus.session, bus_name, flags,
                () => {
                    this._active_names.add(bus_name);
                    this.emit_signal('StatusNotifierHostRegistered');
                },
                () => {
                    this._active_names.delete(bus_name);
                    if (this._active_names.size === 0) {
                        this.emit_signal('StatusNotifierHostUnregistered');
                    }
                },
            );
            this._owned_names.push(id);
        }
    }

    RegisterStatusNotifierItemAsync(params, invocation) {
        const [service] = params;
        const sender = invocation.get_sender() || '';
        const parsed = parse_sni_service(service, sender);
        if (!parsed) {
            invocation.return_dbus_error(
                'org.freedesktop.DBus.Error.InvalidArgs',
                'Invalid StatusNotifierItem service or object path',
            );
            return;
        }
        this._on_register?.(parsed.bus_name, parsed.obj_path, sender || null);
        invocation.return_value(null);
    }

    RegisterStatusNotifierHostAsync(_params, invocation) {
        this.emit_signal('StatusNotifierHostRegistered');
        invocation.return_value(null);
    }

    get RegisteredStatusNotifierItems() {
        return this._get_items ? this._get_items() : [];
    }

    get IsStatusNotifierHostRegistered() {
        return this._active_names.size > 0;
    }

    get ProtocolVersion() {
        return 0;
    }

    emit_signal(sig, arg = null) {
        for (const imp of [this.dbus_impl, this.fdo_dbus_impl]) {
            try {
                imp?.emit_signal(sig, arg);
            } catch (err) {
                console.debug('[shoal] WatcherBus emit_signal failed:', sig, err);
            }
        }
    }

    emit_items_changed() {
        const val = new GLib.Variant('as', this.RegisteredStatusNotifierItems);
        for (const imp of [this.dbus_impl, this.fdo_dbus_impl]) {
            try {
                imp?.emit_property_changed('RegisteredStatusNotifierItems', val);
            } catch (err) {
                console.debug('[shoal] WatcherBus emit_property_changed failed:', err);
            }
        }
    }

    scan_existing_items() {
        if (!this.cancellable || this.cancellable.is_cancelled()) return;
        Gio.DBus.session.call(
            'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
            'ListNames', null, new GLib.VariantType('(as)'),
            Gio.DBusCallFlags.NONE, 2500, this.cancellable,
            (conn, res) => {
                if (!this.cancellable || this.cancellable.is_cancelled()) return;
                try {
                    const [names] = conn.call_finish(res).deep_unpack();
                    const limit = Math.min(names.length, MAX_SCAN_NAMES * 4);
                    let registered = 0;
                    for (let i = 0; i < limit && registered < MAX_SCAN_NAMES; i += 1) {
                        const name = names[i];
                        if (name.startsWith('org.kde.StatusNotifierItem-') ||
                            name.startsWith('org.ayatana.StatusNotifierItem-')) {
                            registered += 1;
                            this._on_register?.(name, '/StatusNotifierItem');
                        }
                    }
                } catch (err) {
                    if (!err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                        console.warn('[shoal] D-Bus ListNames scan failed:', err);
                    }
                }
            },
        );
    }

    destroy() {
        if (this.cancellable) {
            this.cancellable.cancel();
            this.cancellable = null;
        }
        for (const id of this._owned_names) {
            try {
                Gio.bus_unown_name(id);
            } catch (err) {
                console.debug('[shoal] WatcherBus unown_name failed:', err);
            }
        }
        this._owned_names.length = 0;
        this._active_names.clear();
        for (const imp of [this.dbus_impl, this.fdo_dbus_impl]) {
            try {
                imp?.unexport();
            } catch (err) {
                console.debug('[shoal] WatcherBus unexport failed:', err);
            }
        }
        this.dbus_impl = null;
        this.fdo_dbus_impl = null;
        this._on_register = null;
        this._get_items = null;
    }
}
