// SPDX-License-Identifier: GPL-3.0-or-later
// Pure HTTP/UNIX response decoder and state parsers for optional Shoal services.

const MAX_PEERS = 15;
const MAX_CONTAINERS = 20;
const ENCODER = new TextEncoder();
const DECODER = new TextDecoder('utf-8');

function concat_chunks(chunks) {
    const total = chunks.reduce((acc, c) => acc + c.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
        out.set(c, offset);
        offset += c.length;
    }
    return out;
}

function decode_chunked_body(raw_body) {
    const bytes = ENCODER.encode(raw_body);
    const chunks = [];
    let pos = 0;
    while (pos < bytes.length) {
        let eol = pos;
        while (eol < bytes.length && bytes[eol] !== 10) eol += 1;
        const line_end = eol > pos && bytes[eol - 1] === 13 ? eol - 1 : eol;
        const size_str = DECODER.decode(bytes.subarray(pos, line_end)).split(';')[0].trim();
        const size = Number.parseInt(size_str, 16);
        if (!Number.isFinite(size) || size <= 0) break;
        const start = eol + 1;
        const end = Math.min(bytes.length, start + size);
        chunks.push(bytes.subarray(start, end));
        pos = end;
        if (pos < bytes.length && bytes[pos] === 13) pos += 1;
        if (pos < bytes.length && bytes[pos] === 10) pos += 1;
    }
    return DECODER.decode(concat_chunks(chunks));
}

export function decode_chunks_utf8(chunks) {
    return DECODER.decode(concat_chunks(chunks));
}

export function build_http_request(method, req_path, host, body_json) {
    const payload = body_json === null || body_json === undefined
        ? ''
        : (typeof body_json === 'string' ? body_json : JSON.stringify(body_json));
    const hdrs = [`${method} ${req_path} HTTP/1.0`, `Host: ${host || 'localhost'}`, 'Connection: close'];
    if (payload) {
        const p_bytes = ENCODER.encode(payload);
        hdrs.push('Content-Type: application/json', `Content-Length: ${p_bytes.length}`);
    }
    return ENCODER.encode(`${hdrs.join('\r\n')}\r\n\r\n${payload}`);
}

export function decode_http_response(raw_text) {
    if (typeof raw_text !== 'string' || !raw_text) return { status: 0, body: '' };
    let sep = raw_text.indexOf('\r\n\r\n');
    let sep_len = 4;
    if (sep < 0) {
        sep = raw_text.indexOf('\n\n');
        sep_len = 2;
    }
    const head = sep >= 0 ? raw_text.slice(0, sep) : raw_text;
    const raw_body = sep >= 0 ? raw_text.slice(sep + sep_len) : '';
    const lines = head.split(/\r?\n/);
    const status_match = (lines[0] || '').match(/^HTTP\/\d+(?:\.\d+)?\s+(\d{3})/i);
    if (!status_match) return { status: 0, body: '' };
    const status = Number.parseInt(status_match[1], 10);
    const chunked = lines.slice(1).some((line) => {
        const idx = line.indexOf(':');
        if (idx <= 0) return false;
        const name = line.slice(0, idx).trim().toLowerCase();
        const val = line.slice(idx + 1).toLowerCase();
        return name === 'transfer-encoding' && val.includes('chunked');
    });
    const body = chunked ? decode_chunked_body(raw_body) : raw_body;
    return { status, body };
}

export function summarize_sysupdate_state(host_ver, new_ver, features = []) {
    const cur = typeof host_ver === 'string' ? host_ver.trim() : '';
    const next = typeof new_ver === 'string' ? new_ver.trim() : '';
    const feat_list = Array.isArray(features)
        ? features.map((f) => (typeof f === 'string' ? f.trim() : String(f?.name || '').trim())).filter(Boolean)
        : [];
    if (!cur && !next) {
        return {
            needs_attention: false,
            host_ver: '',
            new_ver: '',
            features: feat_list,
            title: 'OS Updates · Unavailable',
            body: 'systemd-sysupdated is not active',
        };
    }
    if (next && next !== cur) {
        const feat_note = feat_list.length > 0 ? ` · ${feat_list.length} features` : '';
        return {
            needs_attention: true,
            host_ver: cur,
            new_ver: next,
            features: feat_list,
            title: `OS Update Available · ${next}`,
            body: cur ? `Current: ${cur}${feat_note}` : `Version ${next} ready`,
        };
    }
    const feat_note = feat_list.length > 0
        ? `System image is current (${feat_list.length} optional feature${feat_list.length === 1 ? '' : 's'})`
        : 'System image is current';
    return {
        needs_attention: false,
        host_ver: cur,
        new_ver: '',
        features: feat_list,
        title: `OS Up to Date · ${cur}`,
        body: feat_note,
    };
}

function pick_tailscale_ip(ips) {
    if (!Array.isArray(ips) || ips.length === 0) return '';
    const v4 = ips.find((ip) => typeof ip === 'string' && !ip.includes(':'));
    return String(v4 || ips[0] || '').trim();
}

export function parse_tailscale_status(json_obj) {
    if (!json_obj || typeof json_obj !== 'object') {
        return {
            state: 'offline', connected: false, self_ip: '', dns_name: '',
            tailnet: '', exit_node: '', peers: [],
        };
    }
    const state = String(json_obj.BackendState || 'Stopped');
    const connected = state === 'Running';
    const self = json_obj.Self && typeof json_obj.Self === 'object' ? json_obj.Self : {};
    const self_ip = pick_tailscale_ip(self.TailscaleIPs);
    const dns_name = String(self.DNSName || '').replace(/\.$/, '') || String(self.HostName || '').trim();
    const tailnet = String(json_obj.CurrentTailnet?.Name || '').trim();
    const peer_vals = json_obj.Peer && typeof json_obj.Peer === 'object' ? Object.values(json_obj.Peer) : [];
    let exit_node = '';
    const peers = [];
    for (const p of peer_vals) {
        if (!p || typeof p !== 'object') continue;
        const p_dns = String(p.DNSName || '').replace(/\.$/, '');
        const name = String(p.HostName || p_dns || '').trim();
        const ip = pick_tailscale_ip(p.TailscaleIPs);
        if (!name && !ip) continue;
        const is_exit = Boolean(p.ExitNode);
        if (is_exit && !exit_node) exit_node = name || ip;
        peers.push({
            id: String(p.ID || name || ip),
            name: name || ip,
            dns_name: p_dns,
            ip,
            online: Boolean(p.Online),
            os: String(p.OS || ''),
            exit_node: is_exit,
        });
    }
    peers.sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
    return {
        state, connected, self_ip, dns_name, tailnet,
        exit_node: exit_node || String(json_obj.ExitNodeStatus?.ID || ''),
        peers: peers.slice(0, MAX_PEERS),
    };
}

export function format_tailscale_tooltip(parsed) {
    if (!parsed || parsed.state === 'offline') {
        return { title: 'Tailscale · Offline', body: 'tailscaled socket unreachable' };
    }
    if (parsed.connected) {
        const online_n = parsed.peers.filter((p) => p.online).length;
        const peer_txt = parsed.peers.length > 0 ? `${online_n}/${parsed.peers.length} peers online` : '';
        const body = [parsed.self_ip, parsed.tailnet, peer_txt].filter(Boolean).join(' · ');
        return { title: 'Tailscale · Connected', body: body || 'Connected' };
    }
    return { title: `Tailscale · ${parsed.state}`, body: parsed.self_ip || 'Disconnected' };
}

export function parse_podman_containers(json_arr, sock_up = true) {
    if (!sock_up) {
        return {
            sock_up: false, total: 0, running: 0, containers: [],
            title: 'Podman · Inactive', body: 'Podman socket is not running',
        };
    }
    const raw = Array.isArray(json_arr) ? json_arr : [];
    const mapped = raw.map((c) => {
        const full_id = String(c?.Id || '').trim();
        const id = full_id.slice(0, 12);
        const raw_name = Array.isArray(c?.Names) && c.Names[0] ? String(c.Names[0]) : id;
        const name = raw_name.replace(/^\//, '') || id || 'container';
        const state = String(c?.State || 'unknown').toLowerCase();
        return {
            id: full_id || id,
            short_id: id,
            name,
            image: String(c?.Image || ''),
            state,
            running: state === 'running',
            status: String(c?.Status || state),
        };
    });
    mapped.sort((a, b) => Number(b.running) - Number(a.running) || a.name.localeCompare(b.name));
    const total = mapped.length;
    const running = mapped.filter((c) => c.running).length;
    const title = running > 0
        ? `Podman · ${running}/${total} Running`
        : `Podman · ${total} Container${total === 1 ? '' : 's'}`;
    const body = total === 0 ? 'No containers found' : `${running} running, ${total - running} stopped`;
    return { sock_up: true, total, running, containers: mapped.slice(0, MAX_CONTAINERS), title, body };
}

export function normalize_unit_name(raw) {
    if (typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    if (!trimmed || /\s|\//.test(trimmed) || trimmed === '.' || trimmed === '..') return '';
    if (!/^[A-Za-z0-9@._:-]+$/.test(trimmed)) return '';
    return trimmed.includes('.') ? trimmed : `${trimmed}.service`;
}

export function summarize_systemd_units(entries) {
    const list = Array.isArray(entries) ? entries.filter((e) => e && e.unit) : [];
    if (list.length === 0) {
        return {
            needs_attention: false, failed_count: 0, active_count: 0, entries: [],
            title: 'Systemd · No Watched Units', body: 'Add units in Shoal Settings',
        };
    }
    const active_count = list.filter((e) => e.active_state === 'active').length;
    const failed_count = list.filter((e) => e.active_state === 'failed').length;
    const bad = list.filter((e) => e.active_state !== 'active' && e.active_state !== 'activating');
    const needs_attention = bad.length > 0;
    let title = `Systemd · ${active_count}/${list.length} Active`;
    if (failed_count > 0) title = `Systemd · ${failed_count} Failed`;
    else if (needs_attention) title = `Systemd · ${bad.length} Inactive`;
    const body = (needs_attention ? bad : list)
        .slice(0, 3)
        .map((e) => (needs_attention ? `${e.unit}: ${e.active_state}` : e.unit))
        .join(', ');
    return { needs_attention, failed_count, active_count, entries: list, title, body };
}
