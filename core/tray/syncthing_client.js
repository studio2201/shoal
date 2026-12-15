// SPDX-License-Identifier: GPL-3.0-or-later
// Pure Syncthing XML config parser, URL builder, path expander, and REST state summarizer.

function decode_xml_entities(raw) {
    if (typeof raw !== 'string' || !raw) return '';
    return raw
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;|&#x27;/g, "'")
        .replace(/&amp;/g, '&');
}

function read_attr(attrs, name) {
    if (!attrs) return '';
    const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
    const match = attrs.match(re);
    return decode_xml_entities((match?.[1] ?? match?.[2] ?? '').trim());
}
function normalize_gui_address(raw_addr) {
    const clean = decode_xml_entities(String(raw_addr || '')).trim();
    if (!clean || clean.startsWith('/') || clean.startsWith('unix://')) return null;
    let [host, port_str] = ['', ''];
    if (clean.startsWith('[')) {
        const idx = clean.indexOf(']:');
        if (idx < 0) return null;
        [host, port_str] = [clean.slice(0, idx + 1), clean.slice(idx + 2)];
    } else {
        const idx = clean.lastIndexOf(':');
        if (idx <= 0) return null;
        [host, port_str] = [clean.slice(0, idx), clean.slice(idx + 1)];
    }
    if (!/^\d{1,5}$/.test(port_str)) return null;
    const port = Number(port_str);
    if (port < 1 || port > 65535) return null;
    const norm_host = host === '0.0.0.0' || host === '[::]' ? '127.0.0.1' : host;
    const bare = norm_host.startsWith('[') && norm_host.endsWith(']') ? norm_host.slice(1, -1) : norm_host;
    const lower = bare.toLowerCase();
    const is_loopback = lower === 'localhost' || lower === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(lower);
    return { address: `${norm_host}:${port}`, is_loopback };
}
function parse_folders(xml_text) {
    const [folders, seen, re] = [[], new Set(), /<folder\b([^>]*)>/gi];
    let match;
    while ((match = re.exec(xml_text)) !== null) {
        const attrs = match[1];
        const [id, label, path] = [read_attr(attrs, 'id'), read_attr(attrs, 'label'), read_attr(attrs, 'path')];
        if (!id && !path) continue;
        const key = `${id}\0${path}`;
        if (seen.has(key)) continue;
        seen.add(key);
        folders.push({ id, label: label || id || path, path });
    }
    return folders;
}

export function build_syncthing_url(cfg, path = '') {
    if (!cfg || (!cfg.base_url && !cfg.address)) return '';
    const base = cfg.base_url || `${cfg.tls ? 'https' : 'http'}://${cfg.address}`;
    const clean_base = base.replace(/\/+$/, '');
    if (!path) return clean_base;
    const clean_path = path.startsWith('/') ? path : `/${path}`;
    return `${clean_base}${clean_path}`;
}

export function parse_syncthing_config(xml_text) {
    if (typeof xml_text !== 'string' || !xml_text) return null;
    const gui_match = xml_text.match(/<gui\b([^>]*)>([\s\S]*?)<\/gui>/i);
    if (!gui_match) return null;
    const attrs = gui_match[1] || '';
    const body = gui_match[2] || '';
    const addr_match = body.match(/<address>([\s\S]*?)<\/address>/i);
    const key_match = body.match(/<apikey>([\s\S]*?)<\/apikey>/i);
    const norm = normalize_gui_address(addr_match?.[1] || '');
    const api_key = decode_xml_entities((key_match?.[1] || '').trim());
    if (!norm || !api_key) return null;
    const enabled = read_attr(attrs, 'enabled').toLowerCase() !== 'false';
    const tls = read_attr(attrs, 'tls').toLowerCase() === 'true';
    const base_url = build_syncthing_url({ tls, address: norm.address });
    const folders = parse_folders(xml_text);
    return {
        enabled,
        tls,
        address: norm.address,
        base_url,
        api_key,
        is_loopback: norm.is_loopback,
        folders,
    };
}

export function expand_home_path(raw_path, home_dir = '') {
    if (typeof raw_path !== 'string') return '';
    const trimmed = raw_path.trim();
    if (!trimmed) return '';
    const home = typeof home_dir === 'string' ? home_dir.replace(/\/+$/, '') : '';
    if (trimmed === '~') return home || '~';
    if (trimmed.startsWith('~/')) return home ? `${home}/${trimmed.slice(2)}` : trimmed;
    return trimmed;
}

export function extract_syncthing_total_bytes(conn_json = null) {
    const tot = conn_json?.total;
    if (!tot || typeof tot !== 'object') return null;
    const rx = Number(tot.inBytesTotal);
    const tx = Number(tot.outBytesTotal);
    return Number.isFinite(rx) && Number.isFinite(tx) ? rx + tx : null;
}

export function is_syncthing_syncing(comp_json = null, transfer_active = false) {
    if (transfer_active) return true;
    if (!comp_json || typeof comp_json !== 'object') return false;
    const { needBytes = 0, needItems = 0, needDeletes = 0, completion } = comp_json;
    if (needBytes > 0 || needItems > 0 || needDeletes > 0) return true;
    return typeof completion === 'number' && Number.isFinite(completion) && completion < 100;
}

export function summarize_syncthing_state(
    online, conn_json = null, err_json = null, folders = [], comp_json = null, transfer_active = false,
) {
    const folder_count = Array.isArray(folders) ? folders.length : 0;
    const folder_note = folder_count > 0
        ? `${folder_count} synced folder${folder_count === 1 ? '' : 's'}`
        : 'Connected and idle';
    if (!online) {
        return {
            state: 'offline', needs_attention: false, syncing: false, connected: 0, total: 0, errors: 0,
            title: 'Syncthing · Offline', body: folder_count > 0 ? folder_note : 'Service is not running',
        };
    }
    const conns = conn_json?.connections && typeof conn_json.connections === 'object'
        ? Object.values(conn_json.connections)
        : [];
    const total = conns.length;
    const connected = conns.filter((c) => Boolean(c?.connected)).length;
    const err_list = Array.isArray(err_json?.errors) ? err_json.errors : [];
    const errors = err_list.length;
    if (errors > 0) {
        const first_msg = typeof err_list[0]?.message === 'string' ? err_list[0].message.trim() : '';
        const err_label = `${errors} error${errors === 1 ? '' : 's'}`;
        return {
            state: 'attention', needs_attention: true, syncing: false, connected, total, errors,
            title: 'Syncthing · Online · Attention',
            body: first_msg ? `${err_label} — ${first_msg}` : `${err_label} (${connected}/${total} devices)`,
        };
    }
    const syncing = is_syncthing_syncing(comp_json, transfer_active);
    if (syncing) {
        const pct = typeof comp_json?.completion === 'number' && Number.isFinite(comp_json.completion)
            ? Math.max(0, Math.min(99, Math.floor(comp_json.completion)))
            : null;
        const items = comp_json?.needItems ?? 0;
        const sync_body = items > 0 ? `${items} pending item${items === 1 ? '' : 's'}` : folder_note;
        return {
            state: 'syncing', needs_attention: false, syncing: true, connected, total, errors: 0,
            title: pct !== null ? `Syncthing · Syncing (${pct}%)` : `Syncthing · Syncing (${connected}/${total} devices)`,
            body: sync_body,
        };
    }
    return {
        state: 'online', needs_attention: false, syncing: false, connected, total, errors: 0,
        title: `Syncthing · Online (${connected}/${total} devices)`, body: folder_note,
    };
}
function parse_json_obj(raw_text) {
    if (typeof raw_text !== 'string' || !raw_text.trim()) return null;
    try {
        const raw = JSON.parse(raw_text);
        return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
    } catch (_err) {
        return null;
    }
}
function strip_openclaw_markdown(raw, max_len = 160) {
    if (typeof raw !== 'string') return '';
    const clean = raw.replace(/```[\s\S]*?```/g, ' [code] ').replace(/`([^`]+)`/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[*_~#>]+/g, '').replace(/\s+/g, ' ').trim();
    return clean.length > max_len ? `${clean.slice(0, max_len - 1)}…` : clean;
}
const OC_URL_RE = /^(https?:\/\/(127\.0\.0\.1|localhost|\[::1\])|https:\/\/[a-z0-9.-]+\.ts\.net)(:\d+)?(\/[^\s]*)?$/i;
const OC_HTTPS_RE = /^https:\/\/[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d+)?(\/[^\s]*)?$/i;
export function normalize_openclaw_url(raw_url, fallback = 'http://127.0.0.1:18789/', allow_https = false) {
    const clean = typeof raw_url === 'string' ? raw_url.trim() : '';
    return (OC_URL_RE.test(clean) || (allow_https && OC_HTTPS_RE.test(clean))) ? clean : fallback;
}
export function parse_openclaw_health(raw_text) {
    const raw = parse_json_obj(raw_text);
    if (!raw) return null;
    const norm_st = (v) => {
        const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
        return s === 'critical' || s === 'warn' ? s : 'ok';
    };
    const str = (v) => (typeof v === 'string' ? v.trim() : '');
    const checks = [];
    for (const entry of Array.isArray(raw.checks) ? raw.checks.slice(0, 12) : []) {
        if (!entry || typeof entry !== 'object') continue;
        const name = str(entry.name);
        if (name) checks.push({ name, status: norm_st(entry.status), detail: str(entry.detail) });
    }
    return { status: norm_st(raw.status), updated_at: str(raw.updated_at), summary: str(raw.summary), checks };
}
export function parse_openclaw_shell_state(raw_text) {
    const raw = parse_json_obj(raw_text);
    if (!raw) return null;
    const str = (v) => (typeof v === 'string' ? v.trim() : '');
    const active_tasks = Math.max(0, Math.floor(Number(raw.active_tasks) || 0));
    const attention = [];
    for (const entry of Array.isArray(raw.attention) ? raw.attention.slice(0, 12) : []) {
        if (!entry || typeof entry !== 'object') continue;
        const [title, body] = [strip_openclaw_markdown(str(entry.title), 80), strip_openclaw_markdown(str(entry.body), 160)];
        if (!title && !body) continue;
        attention.push({
            id: str(entry.id), ts: str(entry.ts), kind: str(entry.kind) || 'alert',
            title: title || 'OpenClaw Alert', body, session_key: str(entry.session_key),
        });
    }
    return {
        state: str(raw.state) || 'idle', active_tasks, dashboard_url: normalize_openclaw_url(raw.dashboard_url),
        last_reply: strip_openclaw_markdown(str(raw.last_reply), 160), updated_at: str(raw.updated_at), attention,
    };
}
export function summarize_openclaw_state(gateway_up, shell_state = null, health = null, cfg = null) {
    const gw_url = cfg?.gateway_url || 'http://127.0.0.1:18789/';
    const dashboard_url = cfg?.dashboard_url || shell_state?.dashboard_url || gw_url;
    const [attention, active_tasks] = [shell_state?.attention || [], shell_state?.active_tasks || 0];
    const [last_reply, checks] = [shell_state?.last_reply || '', health?.checks || []];
    if (!gateway_up) {
        const host = gw_url.replace(/^https?:\/\//i, '').replace(/\/.*$/, '') || '127.0.0.1:18789';
        return { state: 'offline', needs_attention: true, degraded: true, active_tasks: 0, attention,
            last_reply, dashboard_url, title: 'OpenClaw · Offline', body: `Gateway unreachable (${host})`, checks: [] };
    }
    const hst = health?.status === 'critical' || health?.status === 'warn' ? health.status : 'ok';
    const degraded = hst !== 'ok';
    const top = attention[0] ?? null;
    if (attention.length > 0) {
        const lbl = top.kind === 'approval' ? 'Needs Approval' : 'Attention';
        return {
            state: 'attention', needs_attention: true, degraded, active_tasks, attention, last_reply, dashboard_url,
            title: `OpenClaw · ${lbl} (${attention.length})`, body: top.body ? `${top.title}: ${top.body}` : top.title, checks,
        };
    }
    if (active_tasks > 0) {
        return {
            state: 'working', needs_attention: false, degraded, active_tasks, attention, last_reply, dashboard_url,
            title: `OpenClaw · Working (${active_tasks})`, body: last_reply || 'Processing request…', checks,
        };
    }
    const title = hst === 'critical' ? 'OpenClaw · Critical' : (hst === 'warn' ? 'OpenClaw · Degraded' : 'OpenClaw · Idle');
    return {
        state: degraded ? 'degraded' : 'idle', needs_attention: degraded, degraded, active_tasks: 0, attention, last_reply,
        dashboard_url, title, body: degraded ? (health?.summary || 'Health check needs attention') : (last_reply || 'Ready'),
        checks,
    };
}
