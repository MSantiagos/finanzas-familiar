#!/usr/bin/env python3
"""
Servidor Local y Sincronizador WiFi con Fusión Determinista (CRDT-Lite) para Finanzas Familiar.
Permite que el Mac y los iPhones de Mauricio y Marie compartan la misma base de datos
en tiempo real a través del WiFi de la casa (http://192.168.x.x:8090) sin pisarse los datos
cuando ambos registran gastos al mismo tiempo.
"""

from datetime import datetime, timezone
import json
import os
import re
import shutil
import socket
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(BASE_DIR, "data")
STATE_FILE = os.path.join(DATA_DIR, "family_state.json")
STATE_LOCK = threading.Lock()
MAX_BODY_BYTES = 10 * 1024 * 1024  # 10 MB máximo por petición POST

ALLOWED_ORIGIN_RE = re.compile(
    r"^https?://(?:"
    r"localhost|127\.0\.0\.1|\[::1\]|"
    r"192\.168\.\d{1,3}\.\d{1,3}|"
    r"10\.\d{1,3}\.\d{1,3}\.\d{1,3}|"
    r"172\.(?:1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}|"
    r"[a-zA-Z0-9_-]+\.local"
    r")(?::\d+)?$"
    r"|^https://msantiagos\.github\.io$",
    re.IGNORECASE,
)

ALLOWED_ROOT_STATIC_FILES = {
    "/",
    "/index.html",
    "/styles.css",
    "/manifest.json",
    "/sw.js",
    "/favicon.ico",
    "/google-sheets-sync/Code.gs",
}
ALLOWED_STATIC_PREFIXES = ("/src/", "/vendor/", "/assets/")
ALLOWED_STATIC_EXTENSIONS = (".html", ".css", ".js", ".mjs", ".json", ".svg", ".png", ".ico", ".woff2")

DEFAULT_FIXED_ORDER = [
    "fix_arriendo",
    "fix_gGCC",
    "fix_luz",
    "fix_agua",
    "fix_gas",
    "fix_internet",
    "fix_suscripciones",
]

DEFAULT_CATEGORIES_CATALOG = [
    {"id": "supermercado", "name": "Supermercado y Feria", "icon": "🛒", "color": "#10b981", "group": "esencial", "defaultBudget": 450000, "description": "Lider, Jumbo, Santa Isabel, feria libre, panadería, carnicería"},
    {"id": "hija", "name": "Hija (Pañales, Leche, Ropa)", "icon": "👶", "color": "#ec4899", "group": "esencial", "defaultBudget": 155000, "description": "Pañales, leche/fórmula, ropa bebé, controles pediátricos, juguetes"},
    {"id": "vivienda_fijos", "name": "Vivienda y Cuentas Fijas", "icon": "🏠", "color": "#3b82f6", "group": "fijo", "defaultBudget": 850000, "description": "Arriendo/Dividendo, Gastos Comunes, Luz, Agua, Gas, Internet"},
    {"id": "salud_farmacia", "name": "Salud y Farmacia", "icon": "💊", "color": "#06b6d4", "group": "esencial", "defaultBudget": 85000, "description": "Cruz Verde, Salcobrand, Ahumada, bonos médicos, exámenes"},
    {"id": "transporte", "name": "Transporte, Auto y Bencina", "icon": "🚗", "color": "#f59e0b", "group": "esencial", "defaultBudget": 140000, "description": "Copec, Shell, TAG, Bip!, Uber/Cabify, estacionamientos"},
    {"id": "delivery_salidas", "name": "Delivery, Salidas y Cafés", "icon": "🍔", "color": "#ef4444", "group": "estilo_vida", "defaultBudget": 105000, "description": "PedidosYa, Uber Eats, restaurantes, helados, cafés, paseos"},
    {"id": "hogar_varios", "name": "Hogar, Aseo y Varios", "icon": "🧹", "color": "#8b5cf6", "group": "esencial", "defaultBudget": 70000, "description": "Sodimac, Casaideas, artículos de aseo, reparaciones, regalos"},
    {"id": "gatos_mascotas", "name": "Gatos (Comida, Arena y Vet)", "icon": "🐱", "color": "#a855f7", "group": "esencial", "defaultBudget": 65000, "description": "Alimento gatos, arena sanitaria, Churu, veterinario, antiparasitarios"},
    {"id": "suscripciones", "name": "Suscripciones y Apps", "icon": "📺", "color": "#6366f1", "group": "fijo", "defaultBudget": 35000, "description": "Netflix, Spotify, iCloud, YouTube, Disney+, ChatGPT, almacenamiento nube"},
    {"id": "suscripciones_anuales", "name": "Suscripciones Anuales (Renovación del Mes)", "icon": "📅", "color": "#0ea5e9", "group": "fijo", "defaultBudget": 0, "isDynamicAnnual": True, "description": "Cobros de renovación anual programados en el mes correspondiente"},
    {"id": "gustos_personales", "name": "Gustos y Compras Personales", "icon": "🎁", "color": "#f97316", "group": "estilo_vida", "defaultBudget": 85000, "description": "Ropa adultos, Falabella, MercadoLibre, hobbies, antojos"},
    {"id": "imprevistos", "name": "Imprevistos y Otros", "icon": "🚨", "color": "#64748b", "group": "esencial", "defaultBudget": 60000, "description": "Gastos no planificados o emergencias menores del mes"},
]


def get_local_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"


def iso_now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _norm_iso(val):
    raw = str(val or "").strip()
    if not raw:
        return ""
    try:
        normalized = raw[:-1] + "+00:00" if raw.endswith(("Z", "z")) else raw
        dt = datetime.fromisoformat(normalized)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        else:
            dt = dt.astimezone(timezone.utc)
        return dt.isoformat(timespec="milliseconds").replace("+00:00", "Z")
    except Exception:
        return raw


def _merge_two_transactions(prev, cand):
    prev_stamp = _norm_iso(prev.get("updatedAt") or prev.get("createdAt") or "")
    cand_stamp = _norm_iso(cand.get("updatedAt") or cand.get("createdAt") or "")
    prev_rec = bool(prev.get("reconciled"))
    cand_rec = bool(cand.get("reconciled"))

    if cand_stamp > prev_stamp:
        winner, loser = cand, prev
    elif prev_stamp > cand_stamp:
        winner, loser = prev, cand
    else:
        if prev_rec and not cand_rec:
            winner, loser = prev, cand
        else:
            winner, loser = cand, prev

    merged_tx = dict(loser)
    merged_tx.update(winner)
    if prev_rec or cand_rec:
        merged_tx["reconciled"] = True
        fp = winner.get("bankFingerprint") or loser.get("bankFingerprint")
        if fp:
            merged_tx["bankFingerprint"] = fp
    return merged_tx


def _fixed_template_sort_key(tpl):
    tpl_id = str(tpl.get("id") or "")
    if tpl_id in DEFAULT_FIXED_ORDER:
        return (0, DEFAULT_FIXED_ORDER.index(tpl_id), tpl_id)
    return (1, 0, tpl_id)


def merge_family_states(existing, incoming):
    """
    Fusiona de forma determinista, idempotente y conmutativa el estado guardado en disco
    con el estado entrante de cualquiera de los iPhones o del Mac, evitando que un dispositivo
    sobrescriba transacciones nuevas creadas en otro dispositivo.
    """
    if not existing or not isinstance(existing, dict):
        return incoming
    if not incoming or not isinstance(incoming, dict):
        return existing

    # 1. Fusionar registro de eliminados (tombstones: { tx_id: iso_timestamp })
    deleted_map = dict(existing.get("deletedTransactionIds") or {})
    for tx_id, del_ts in (incoming.get("deletedTransactionIds") or {}).items():
        prev_ts = _norm_iso(deleted_map.get(tx_id, "") or "")
        if not prev_ts or _norm_iso(del_ts) >= prev_ts:
            deleted_map[tx_id] = del_ts

    # 2. Propagar limpieza de demostración (demoCleared)
    incoming_txs = incoming.get("transactions") if isinstance(incoming.get("transactions"), list) else []
    existing_txs = existing.get("transactions") if isinstance(existing.get("transactions"), list) else []
    has_demo_existing = any(isinstance(t, dict) and t.get("isDemo") for t in existing_txs)
    has_demo_incoming = any(isinstance(t, dict) and t.get("isDemo") for t in incoming_txs)

    demo_cleared = (
        bool(existing.get("demoCleared"))
        or bool(incoming.get("demoCleared"))
        or (has_demo_existing and isinstance(incoming.get("transactions"), list) and not has_demo_incoming)
        or (has_demo_incoming and isinstance(existing.get("transactions"), list) and not has_demo_existing)
    )

    # 3. Fusionar transacciones por ID (gana el updatedAt/createdAt más reciente, preserva reconciled y respeta tombstones LWW)
    tx_by_id = {}
    for tx in existing_txs + incoming_txs:
        if not isinstance(tx, dict):
            continue
        tx_id = tx.get("id")
        if not tx_id:
            continue
        if tx_id in deleted_map:
            tx_stamp = _norm_iso(tx.get("updatedAt") or tx.get("createdAt") or "")
            del_stamp = _norm_iso(deleted_map.get(tx_id) or "")
            if tx_stamp and del_stamp and tx_stamp > del_stamp:
                del deleted_map[tx_id]
            else:
                continue
        if demo_cleared and tx.get("isDemo"):
            continue
        prev = tx_by_id.get(tx_id)
        if not prev:
            tx_by_id[tx_id] = dict(tx)
        else:
            tx_by_id[tx_id] = _merge_two_transactions(prev, tx)

    merged_txs = list(tx_by_id.values())
    merged_txs.sort(
        key=lambda t: (
            str(t.get("date") or ""),
            str(t.get("createdAt") or ""),
            str(t.get("id") or ""),
        ),
        reverse=True,
    )

    # 4. Fusionar contactos aprendidos (Memoria Familiar)
    learned_contacts = dict(existing.get("learnedContacts") or {})
    for ck, cval in (incoming.get("learnedContacts") or {}).items():
        prev_c = learned_contacts.get(ck)
        if not isinstance(prev_c, dict) or not isinstance(cval, dict):
            learned_contacts[ck] = cval
        else:
            prev_u = _norm_iso(prev_c.get("updatedAt") or "")
            next_u = _norm_iso(cval.get("updatedAt") or "")
            if next_u >= prev_u:
                learned_contacts[ck] = cval

    # 5. Fusionar presupuestos mensuales por updatedAt (conservando unión de categorías)
    monthly_budgets = dict(existing.get("monthlyBudgets") or {})
    for ym, cfg in (incoming.get("monthlyBudgets") or {}).items():
        if not isinstance(cfg, dict):
            continue
        if ym not in monthly_budgets or not isinstance(monthly_budgets.get(ym), dict):
            monthly_budgets[ym] = dict(cfg)
        else:
            prev_cfg = monthly_budgets[ym]
            prev_u = _norm_iso(prev_cfg.get("updatedAt") or "")
            new_u = _norm_iso(cfg.get("updatedAt") or "")
            prev_cats = dict(prev_cfg.get("categories") or {})
            new_cats = dict(cfg.get("categories") or {})
            prev_locks = dict(prev_cfg.get("lockedCategories") or {})
            new_locks = dict(cfg.get("lockedCategories") or {})
            lock_u_prev = _norm_iso(prev_cfg.get("lockedCategoriesUpdatedAt") or prev_cfg.get("updatedAt") or "")
            lock_u_new = _norm_iso(cfg.get("lockedCategoriesUpdatedAt") or cfg.get("updatedAt") or "")

            if lock_u_new > lock_u_prev:
                merged_locks = new_locks
                merged_lock_u = cfg.get("lockedCategoriesUpdatedAt") or cfg.get("updatedAt") or ""
            elif lock_u_prev > lock_u_new:
                merged_locks = prev_locks
                merged_lock_u = prev_cfg.get("lockedCategoriesUpdatedAt") or prev_cfg.get("updatedAt") or ""
            else:
                merged_locks = dict(prev_locks)
                merged_locks.update(new_locks)
                merged_lock_u = (
                    prev_cfg.get("lockedCategoriesUpdatedAt")
                    or cfg.get("lockedCategoriesUpdatedAt")
                    or prev_cfg.get("updatedAt")
                    or cfg.get("updatedAt")
                    or ""
                )

            if new_u >= prev_u:
                merged_cats = dict(prev_cats)
                merged_cats.update(new_cats)
                merged_m = dict(prev_cfg)
                merged_m.update(cfg)
                merged_m["categories"] = merged_cats
                merged_m["lockedCategories"] = merged_locks
                merged_m["lockedCategoriesUpdatedAt"] = merged_lock_u
                monthly_budgets[ym] = merged_m
            else:
                merged_cats = dict(new_cats)
                merged_cats.update(prev_cats)
                merged_m = dict(cfg)
                merged_m.update(prev_cfg)
                merged_m["categories"] = merged_cats
                merged_m["lockedCategories"] = merged_locks
                merged_m["lockedCategoriesUpdatedAt"] = merged_lock_u
                monthly_budgets[ym] = merged_m

    # Asegurar que todas las categorías del catálogo base estén presentes en categories y monthlyBudgets
    cats_by_id = {c["id"]: dict(c) for c in DEFAULT_CATEGORIES_CATALOG}
    for c_list in (existing.get("categories") or [], incoming.get("categories") or []):
        if isinstance(c_list, list):
            for c_item in c_list:
                if isinstance(c_item, dict) and c_item.get("id"):
                    cid = c_item["id"]
                    base_c = cats_by_id.get(cid, {})
                    merged_c = dict(base_c)
                    merged_c.update(c_item)
                    cats_by_id[cid] = merged_c

    canonical_ids = [c["id"] for c in DEFAULT_CATEGORIES_CATALOG]
    merged_categories = sorted(
        cats_by_id.values(),
        key=lambda x: (
            0 if x.get("id") in canonical_ids else 1,
            canonical_ids.index(x.get("id")) if x.get("id") in canonical_ids else 0,
            str(x.get("id") or ""),
        ),
    )

    for ym, m_cfg in monthly_budgets.items():
        if isinstance(m_cfg, dict):
            m_cats = dict(m_cfg.get("categories") or {})
            for c_def in merged_categories:
                cid = c_def["id"]
                if cid not in m_cats:
                    m_cats[cid] = c_def.get("defaultBudget", 50000)
            m_cfg["categories"] = m_cats

    # 6. Fusionar plantillas de gastos fijos por ID (respetando deletedFixedTemplateIds LWW)
    deleted_fixed = dict(existing.get("deletedFixedTemplateIds") or {})
    for f_id, del_ts in (incoming.get("deletedFixedTemplateIds") or {}).items():
        prev_ts = _norm_iso(deleted_fixed.get(f_id, "") or "")
        if not prev_ts or _norm_iso(del_ts) >= prev_ts:
            deleted_fixed[f_id] = del_ts

    tpl_by_id = {}
    for t in (existing.get("fixedTemplates") or []) + (incoming.get("fixedTemplates") or []):
        if not isinstance(t, dict) or not t.get("id"):
            continue
        tid = t["id"]
        if tid in deleted_fixed:
            tpl_stamp = _norm_iso(t.get("updatedAt") or t.get("createdAt") or "")
            del_stamp = _norm_iso(deleted_fixed.get(tid) or "")
            if tpl_stamp and del_stamp and tpl_stamp > del_stamp:
                del deleted_fixed[tid]
            else:
                continue
        norm_t = dict(t)
        if tid == "fix_suscripciones" and norm_t.get("categoryId") == "gustos_personales":
            norm_t["categoryId"] = "suscripciones"
        if tid not in tpl_by_id:
            tpl_by_id[tid] = norm_t
        else:
            prev_u = _norm_iso(tpl_by_id[tid].get("updatedAt") or "")
            new_u = _norm_iso(norm_t.get("updatedAt") or "")
            if new_u >= prev_u:
                tpl_by_id[tid] = norm_t

    merged_templates = sorted(tpl_by_id.values(), key=_fixed_template_sort_key)

    # 6b. Fusionar Bóveda de Patrimonio Intocable (patrimonyItems + deletedPatrimonyIds)
    deleted_patrimony = dict(existing.get("deletedPatrimonyIds") or {})
    for p_id, del_ts in (incoming.get("deletedPatrimonyIds") or {}).items():
        prev_ts = _norm_iso(deleted_patrimony.get(p_id, "") or "")
        if not prev_ts or _norm_iso(del_ts) >= prev_ts:
            deleted_patrimony[p_id] = del_ts

    pat_by_id = {}
    for item in (existing.get("patrimonyItems") or []) + (incoming.get("patrimonyItems") or []):
        if not isinstance(item, dict) or not item.get("id"):
            continue
        pid = item["id"]
        if pid in deleted_patrimony:
            item_stamp = _norm_iso(item.get("updatedAt") or item.get("createdAt") or "")
            del_stamp = _norm_iso(deleted_patrimony.get(pid) or "")
            if item_stamp and del_stamp and item_stamp > del_stamp:
                del deleted_patrimony[pid]
            else:
                continue
        if pid not in pat_by_id:
            pat_by_id[pid] = dict(item)
        else:
            prev_u = _norm_iso(pat_by_id[pid].get("updatedAt") or pat_by_id[pid].get("createdAt") or "")
            new_u = _norm_iso(item.get("updatedAt") or item.get("createdAt") or "")
            if new_u >= prev_u:
                merged_item = dict(pat_by_id[pid])
                merged_item.update(item)
                pat_by_id[pid] = merged_item

    merged_patrimony = sorted(
        pat_by_id.values(),
        key=lambda x: (
            -float(x.get("amountCLP") if x.get("amountCLP") is not None else (x.get("amount") or 0)),
            str(x.get("id") or ""),
        ),
    )

    # 6c. Fusionar familyConfig por updatedAt
    existing_fc = existing.get("familyConfig") if isinstance(existing.get("familyConfig"), dict) else None
    incoming_fc = incoming.get("familyConfig") if isinstance(incoming.get("familyConfig"), dict) else None
    merged_fc = incoming_fc or existing_fc
    if existing_fc and incoming_fc:
        fc_u_exist = _norm_iso(existing_fc.get("updatedAt") or "")
        fc_u_inc = _norm_iso(incoming_fc.get("updatedAt") or "")
        if fc_u_exist and fc_u_inc:
            merged_fc = incoming_fc if fc_u_inc >= fc_u_exist else existing_fc
        elif fc_u_exist and not fc_u_inc:
            merged_fc = existing_fc
        else:
            merged_fc = incoming_fc

    # 6d. Fusionar Suscripciones Anuales Dinámicas (annualSubscriptions + deletedAnnualSubscriptionIds)
    deleted_annual = dict(existing.get("deletedAnnualSubscriptionIds") or {})
    for sub_id, del_ts in (incoming.get("deletedAnnualSubscriptionIds") or {}).items():
        prev_ts = _norm_iso(deleted_annual.get(sub_id, "") or "")
        if not prev_ts or _norm_iso(del_ts) >= prev_ts:
            deleted_annual[sub_id] = del_ts

    annual_by_id = {}
    for sub in (existing.get("annualSubscriptions") or []) + (incoming.get("annualSubscriptions") or []):
        if not isinstance(sub, dict) or not sub.get("id"):
            continue
        sid = sub["id"]
        if sid in deleted_annual:
            sub_stamp = _norm_iso(sub.get("updatedAt") or sub.get("createdAt") or "")
            del_stamp = _norm_iso(deleted_annual.get(sid) or "")
            if sub_stamp and del_stamp and sub_stamp > del_stamp:
                del deleted_annual[sid]
            else:
                continue
        if sid not in annual_by_id:
            annual_by_id[sid] = dict(sub)
        else:
            prev_u = _norm_iso(annual_by_id[sid].get("updatedAt") or annual_by_id[sid].get("createdAt") or "")
            new_u = _norm_iso(sub.get("updatedAt") or sub.get("createdAt") or "")
            if new_u >= prev_u:
                merged_sub = dict(annual_by_id[sid])
                merged_sub.update(sub)
                annual_by_id[sid] = merged_sub

    merged_annual_subs = sorted(
        annual_by_id.values(),
        key=lambda x: (int(x.get("billingMonth") or 1), str(x.get("name") or ""), str(x.get("id") or "")),
    )

    # 7. Fusionar integraciones compartidas (con soporte LWW por updatedAt para permitir rotación/limpieza)
    si_exist = existing.get("sharedIntegrations") if isinstance(existing.get("sharedIntegrations"), dict) else {}
    si_inc = incoming.get("sharedIntegrations") if isinstance(incoming.get("sharedIntegrations"), dict) else {}
    si_u_exist = _norm_iso(si_exist.get("updatedAt") or "")
    si_u_inc = _norm_iso(si_inc.get("updatedAt") or "")

    shared_integrations = {
        "googleSheetsWebhookUrl": "",
        "geminiApiKey": "",
    }
    if si_u_exist and si_u_inc:
        first_si, second_si = (si_exist, si_inc) if si_u_inc >= si_u_exist else (si_inc, si_exist)
        shared_integrations.update(first_si)
        shared_integrations.update(second_si)
    else:
        for src in (si_exist, si_inc):
            for k, v in src.items():
                if v is not None and str(v).strip() != "":
                    shared_integrations[k] = v
                elif k not in shared_integrations:
                    shared_integrations[k] = v

    if shared_integrations.get("googleSheetsUrl") and not shared_integrations.get("googleSheetsWebhookUrl"):
        shared_integrations["googleSheetsWebhookUrl"] = shared_integrations["googleSheetsUrl"]
    if shared_integrations.get("googleSheetsWebhookUrl") and not shared_integrations.get("googleSheetsUrl"):
        shared_integrations["googleSheetsUrl"] = shared_integrations["googleSheetsWebhookUrl"]

    existing_last = _norm_iso(existing.get("lastUpdated") or "")
    incoming_last = _norm_iso(incoming.get("lastUpdated") or "")
    if incoming_last >= existing_last:
        latest_stamp = incoming.get("lastUpdated") or existing.get("lastUpdated")
    else:
        latest_stamp = existing.get("lastUpdated") or incoming.get("lastUpdated")

    merged = dict(existing)
    merged.update(incoming)
    merged.update(
        {
            "version": 3,
            "familyConfig": merged_fc,
            "categories": merged_categories,
            "monthlyBudgets": monthly_budgets,
            "fixedTemplates": merged_templates,
            "deletedFixedTemplateIds": deleted_fixed,
            "annualSubscriptions": merged_annual_subs,
            "deletedAnnualSubscriptionIds": deleted_annual,
            "transactions": merged_txs,
            "deletedTransactionIds": deleted_map,
            "patrimonyItems": merged_patrimony,
            "deletedPatrimonyIds": deleted_patrimony,
            "learnedContacts": learned_contacts,
            "sharedIntegrations": shared_integrations,
            "demoCleared": demo_cleared,
            "lastUpdated": latest_stamp if latest_stamp else iso_now(),
        }
    )
    return merged


def _read_disk_state():
    """Lee de forma segura el archivo STATE_FILE en disco sin lanzar excepciones ante JSON corrupto."""
    if not os.path.exists(STATE_FILE):
        return None, None
    try:
        with open(STATE_FILE, "r", encoding="utf-8") as f:
            raw = f.read().strip()
        if not raw:
            return None, None
        data = json.loads(raw)
        if not isinstance(data, dict):
            return None, "El archivo de estado no contiene un objeto JSON válido"
        return data, None
    except Exception as e:
        return None, str(e)


class FinanzasHandler(SimpleHTTPRequestHandler):
    def _is_origin_allowed(self):
        origin = (self.headers.get("Origin") or "").strip()
        sec_site = (self.headers.get("Sec-Fetch-Site") or "").strip().lower()
        if not origin:
            if sec_site == "cross-site":
                return False
            return True
        return bool(ALLOWED_ORIGIN_RE.match(origin))

    def _is_pin_authorized(self, existing_data, parsed_url, body_dict=None):
        env_pin = (os.environ.get("FINANZAS_SYNC_PIN") or "").strip()
        stored_pin = ""
        if isinstance(existing_data, dict):
            si = existing_data.get("sharedIntegrations")
            if isinstance(si, dict):
                stored_pin = str(si.get("syncPin") or "").strip()
        required_pin = env_pin or stored_pin
        if not required_pin:
            return True

        header_pin = (self.headers.get("X-Family-Pin") or "").strip()
        query_params = parse_qs(parsed_url.query or "")
        query_pin = (query_params.get("pin", [""])[0] or "").strip()
        body_pin = ""
        if isinstance(body_dict, dict):
            body_pin = str(body_dict.get("syncPin") or "").strip()
            if not body_pin:
                pl = body_dict.get("payload")
                if isinstance(pl, dict) and isinstance(pl.get("sharedIntegrations"), dict):
                    body_pin = str(pl["sharedIntegrations"].get("syncPin") or "").strip()

        provided = header_pin or query_pin or body_pin
        return provided == required_pin

    def _is_allowed_static_path(self, raw_path):
        clean_path = unquote(urlparse(raw_path).path or "/")
        if clean_path in ALLOWED_ROOT_STATIC_FILES:
            return True
        if not clean_path.startswith(ALLOWED_STATIC_PREFIXES):
            return False
        if not clean_path.endswith(ALLOWED_STATIC_EXTENSIONS):
            return False
        rel_path = clean_path.lstrip("/")
        full_real = os.path.realpath(os.path.join(BASE_DIR, rel_path))
        base_real = os.path.realpath(BASE_DIR)
        if not full_real.startswith(base_real + os.sep):
            return False
        for forbidden_dir in ("data", ".git", "tests", "google-sheets-sync"):
            forb_real = os.path.realpath(os.path.join(BASE_DIR, forbidden_dir))
            if full_real == forb_real or full_real.startswith(forb_real + os.sep):
                return False
        return True

    def list_directory(self, path):
        self._send_json(403, {"status": "error", "message": "Listado de directorios deshabilitado por seguridad"})
        return None

    def end_headers(self):
        origin = (self.headers.get("Origin") or "").strip()
        if origin and ALLOWED_ORIGIN_RE.match(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        elif not origin:
            self.send_header("Access-Control-Allow-Origin", "http://localhost:8090")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Family-Pin")
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def _send_json(self, status_code, payload):
        body_bytes = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body_bytes)))
        self.end_headers()
        self.wfile.write(body_bytes)

    def do_OPTIONS(self):
        if not self._is_origin_allowed():
            self._send_json(403, {"status": "error", "message": "Origen no autorizado"})
            return
        self.send_response(200)
        self.end_headers()

    def do_HEAD(self):
        parsed = urlparse(self.path)
        if not self._is_origin_allowed() or not self._is_allowed_static_path(parsed.path):
            self.send_response(403)
            self.end_headers()
            return
        return super().do_HEAD()

    def do_GET(self):
        if not self._is_origin_allowed():
            self._send_json(403, {"status": "error", "message": "Origen no autorizado"})
            return

        parsed = urlparse(self.path)
        if parsed.path == "/api/health":
            with STATE_LOCK:
                data, _ = _read_disk_state()
            txs = data.get("transactions") if isinstance(data, dict) else []
            tx_count = len(txs) if isinstance(txs, list) else 0
            self._send_json(
                200,
                {
                    "status": "ok",
                    "version": 3,
                    "localIp": get_local_ip(),
                    "transactionCount": tx_count,
                },
            )
            return

        if parsed.path == "/api/state":
            with STATE_LOCK:
                data, err = _read_disk_state()
            if not self._is_pin_authorized(data, parsed):
                self._send_json(
                    403,
                    {"status": "error", "localIp": get_local_ip(), "message": "PIN familiar inválido o requerido"},
                )
                return
            if err:
                self._send_json(
                    200,
                    {"status": "error", "localIp": get_local_ip(), "message": err},
                )
            elif data is not None:
                self._send_json(
                    200,
                    {"status": "ok", "localIp": get_local_ip(), "payload": data},
                )
            else:
                self._send_json(
                    200,
                    {"status": "empty", "localIp": get_local_ip()},
                )
            return

        if parsed.path == "/api/info":
            self._send_json(
                200,
                {"status": "ok", "localIp": get_local_ip(), "port": 8090},
            )
            return

        if not self._is_allowed_static_path(parsed.path):
            self._send_json(403, {"status": "error", "message": "Acceso denegado a ruta protegida"})
            return

        return super().do_GET()

    def do_POST(self):
        if not self._is_origin_allowed():
            self._send_json(403, {"status": "error", "message": "Origen no autorizado"})
            return

        parsed = urlparse(self.path)
        if parsed.path == "/api/state":
            try:
                raw_len = self.headers.get("Content-Length", "0")
                length = max(0, int(raw_len))
            except (ValueError, TypeError):
                length = 0

            if length > MAX_BODY_BYTES:
                self._send_json(
                    413,
                    {"status": "error", "message": "El tamaño del payload excede el máximo permitido (10 MB)"},
                )
                return

            raw_body = (
                self.rfile.read(length).decode("utf-8", errors="replace")
                if length > 0
                else ""
            )
            if not raw_body.strip():
                self._send_json(
                    400,
                    {"status": "error", "message": "Cuerpo JSON vacío"},
                )
                return

            try:
                body = json.loads(raw_body)
            except json.JSONDecodeError as e:
                self._send_json(
                    400,
                    {"status": "error", "message": f"JSON inválido: {e.msg}"},
                )
                return

            if not isinstance(body, dict):
                self._send_json(
                    400,
                    {"status": "error", "message": "El cuerpo de la petición debe ser un objeto JSON"},
                )
                return

            incoming_payload = body.get("payload", body)
            if not isinstance(incoming_payload, dict):
                self._send_json(
                    400,
                    {"status": "error", "message": "El campo payload debe ser un objeto JSON"},
                )
                return

            try:
                os.makedirs(DATA_DIR, exist_ok=True)
                with STATE_LOCK:
                    existing_payload, read_err = _read_disk_state()
                    if read_err and os.path.exists(STATE_FILE):
                        self._send_json(
                            500,
                            {
                                "status": "error",
                                "message": f"Error leyendo estado en disco, abortando sobrescritura: {read_err}",
                            },
                        )
                        return

                    if not self._is_pin_authorized(existing_payload, parsed, body):
                        self._send_json(
                            403,
                            {"status": "error", "message": "PIN familiar inválido o requerido"},
                        )
                        return

                    merged_payload = merge_family_states(existing_payload, incoming_payload)
                    tmp_file = f"{STATE_FILE}.tmp.{os.getpid()}.{threading.get_ident()}"
                    with open(tmp_file, "w", encoding="utf-8") as f:
                        json.dump(merged_payload, f, ensure_ascii=False, indent=2)
                    if os.path.exists(STATE_FILE):
                        try:
                            shutil.copy2(STATE_FILE, f"{STATE_FILE}.bak")
                        except Exception:
                            pass
                    os.replace(tmp_file, STATE_FILE)

                self._send_json(
                    200,
                    {
                        "status": "ok",
                        "localIp": get_local_ip(),
                        "savedAt": merged_payload.get("lastUpdated"),
                        "payload": merged_payload,
                    },
                )
            except Exception as e:
                self._send_json(
                    500,
                    {"status": "error", "message": str(e)},
                )
            return

        self._send_json(404, {"status": "error", "message": "Ruta no encontrada"})


if __name__ == "__main__":
    os.chdir(BASE_DIR)
    port = 8090
    ip = get_local_ip()
    print(f"Servidor Finanzas Familiar activo en http://localhost:{port} y http://{ip}:{port}", flush=True)
    server = ThreadingHTTPServer(("0.0.0.0", port), FinanzasHandler)
    server.serve_forever()
