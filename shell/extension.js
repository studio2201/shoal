// SPDX-License-Identifier: GPL-3.0-or-later
// GNOME Shell extension entrypoint (TrayExtension extends Extension) managing enable/disable.

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import { TrayWatcher } from './tray/watcher.js';

export default class TrayExtension extends Extension {
    constructor(metadata) {
        super(metadata);
        this.watcher = null;
    }

    enable() {
        if (this.watcher !== null) return;
        this.watcher = new TrayWatcher(this);
    }

    disable() {
        if (this.watcher !== null) {
            this.watcher.destroy();
            this.watcher = null;
        }
    }
}
