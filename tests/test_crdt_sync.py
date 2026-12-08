import json
import os
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import server


class TestCRDTMergeEngine(unittest.TestCase):
    def test_concurrent_iphone_transactions_mauricio_and_marie(self):
        """Mauricio y Marie registran gastos al mismo tiempo en sus iPhones: ninguno se pierde y el orden es determinista."""
        state_mauricio = {
            "version": 3,
            "lastUpdated": "2026-11-02T12:00:00Z",
            "transactions": [
                {
                    "id": "tx_mauricio_1",
                    "date": "2026-11-02",
                    "type": "expense",
                    "amount": 35000,
                    "categoryId": "transporte",
                    "paymentMethod": "cmr_falabella",
                    "author": "el",
                    "note": "Bencina Copec",
                    "reconciled": False,
                    "createdAt": "2026-11-02T11:50:00Z",
                    "updatedAt": "2026-11-02T11:50:00Z",
                }
            ],
            "deletedTransactionIds": {},
            "learnedContacts": {"copec": {"flow": "out", "suggestedCategoryId": "transporte"}},
            "monthlyBudgets": {},
            "fixedTemplates": [],
            "sharedIntegrations": {"googleSheetsWebhookUrl": "https://script.google.com/macros/s/abc/exec"},
            "demoCleared": True,
        }

        state_marie = {
            "version": 3,
            "lastUpdated": "2026-11-02T12:01:00Z",
            "transactions": [
                {
                    "id": "tx_marie_1",
                    "date": "2026-11-02",
                    "type": "expense",
                    "amount": 42900,
                    "categoryId": "hija",
                    "paymentMethod": "cuenta_mujer",
                    "author": "ella",
                    "note": "Pañales y crema",
                    "reconciled": False,
                    "createdAt": "2026-11-02T11:55:00Z",
                    "updatedAt": "2026-11-02T11:55:00Z",
                }
            ],
            "deletedTransactionIds": {},
            "learnedContacts": {"cruz verde": {"flow": "out", "suggestedCategoryId": "salud_farmacia"}},
            "monthlyBudgets": {},
            "fixedTemplates": [],
            "sharedIntegrations": {"geminiApiKey": "AIzaSyTestKey123"},
            "demoCleared": True,
        }

        merged_ab = server.merge_family_states(state_mauricio, state_marie)
        merged_ba = server.merge_family_states(state_marie, state_mauricio)

        self.assertEqual(len(merged_ab["transactions"]), 2)
        self.assertEqual(
            [t["id"] for t in merged_ab["transactions"]],
            ["tx_marie_1", "tx_mauricio_1"],
        )
        # Conmutatividad en transacciones, tombstones, contactos e integraciones
        self.assertEqual(merged_ab["transactions"], merged_ba["transactions"])
        self.assertEqual(merged_ab["learnedContacts"], merged_ba["learnedContacts"])
        self.assertEqual(merged_ab["sharedIntegrations"], merged_ba["sharedIntegrations"])
        self.assertEqual(
            merged_ab["sharedIntegrations"]["googleSheetsWebhookUrl"],
            "https://script.google.com/macros/s/abc/exec",
        )
        self.assertEqual(merged_ab["sharedIntegrations"]["geminiApiKey"], "AIzaSyTestKey123")

        # Idempotencia: fusionar nuevamente con cualquiera de los estados no altera el resultado
        merged_idemp = server.merge_family_states(merged_ab, state_marie)
        self.assertEqual(merged_idemp, merged_ab)

    def test_tombstones_win_against_stale_transactions_and_keep_latest_timestamp(self):
        """Un movimiento eliminado en un dispositivo no debe revivir cuando otro dispositivo sincroniza su copia antigua."""
        state_with_delete = {
            "lastUpdated": "2026-11-02T14:00:00Z",
            "transactions": [],
            "deletedTransactionIds": {
                "tx_1": "2026-11-02T14:00:00Z",
                "tx_2": "2026-11-02T10:00:00Z",
            },
            "demoCleared": True,
        }
        state_stale_device = {
            "lastUpdated": "2026-11-02T13:00:00Z",
            "transactions": [
                {
                    "id": "tx_1",
                    "date": "2026-11-01",
                    "type": "expense",
                    "amount": 15000,
                    "updatedAt": "2026-11-02T12:00:00Z",
                },
                {
                    "id": "tx_keep",
                    "date": "2026-11-02",
                    "type": "expense",
                    "amount": 25000,
                    "updatedAt": "2026-11-02T12:30:00Z",
                },
            ],
            "deletedTransactionIds": {
                "tx_2": "2026-11-02T15:30:00Z",
            },
            "demoCleared": True,
        }

        merged = server.merge_family_states(state_with_delete, state_stale_device)
        tx_ids = [t["id"] for t in merged["transactions"]]
        self.assertEqual(tx_ids, ["tx_keep"])
        self.assertEqual(merged["deletedTransactionIds"]["tx_1"], "2026-11-02T14:00:00Z")
        self.assertEqual(merged["deletedTransactionIds"]["tx_2"], "2026-11-02T15:30:00Z")

    def test_reconciled_preservation_and_updated_at_tie_breaking(self):
        """Si una transacción fue conciliada con el banco, preserva reconciled=True incluso si se edita la nota o llega desfasada."""
        tx_reconciled = {
            "id": "tx_lider",
            "date": "2026-11-01",
            "type": "expense",
            "amount": 48500,
            "note": "Compra Hiper Lider",
            "reconciled": True,
            "bankFingerprint": "fp_2026-11-01_out_48500_comprahiperlider",
            "createdAt": "2026-11-01T19:45:00Z",
            "updatedAt": "2026-11-01T20:00:00Z",
        }
        tx_newer_note_unreconciled = {
            "id": "tx_lider",
            "date": "2026-11-01",
            "type": "expense",
            "amount": 48500,
            "note": "Compra Hiper Lider (Semana 1)",
            "reconciled": False,
            "createdAt": "2026-11-01T19:45:00Z",
            "updatedAt": "2026-11-01T21:00:00Z",
        }

        state_a = {"transactions": [tx_reconciled], "demoCleared": True, "lastUpdated": "2026-11-01T20:00:00Z"}
        state_b = {"transactions": [tx_newer_note_unreconciled], "demoCleared": True, "lastUpdated": "2026-11-01T21:00:00Z"}

        merged_1 = server.merge_family_states(state_a, state_b)
        merged_2 = server.merge_family_states(state_b, state_a)

        self.assertEqual(merged_1["transactions"][0]["note"], "Compra Hiper Lider (Semana 1)")
        self.assertTrue(merged_1["transactions"][0]["reconciled"])
        self.assertEqual(
            merged_1["transactions"][0]["bankFingerprint"],
            "fp_2026-11-01_out_48500_comprahiperlider",
        )
        self.assertEqual(merged_1["transactions"], merged_2["transactions"])

    def test_demo_cleaning_propagation(self):
        """Cuando uno de los dispositivos limpia las transacciones isDemo, la limpieza se propaga al fusionar."""
        state_with_demo = {
            "transactions": [
                {"id": "tx_demo_1", "date": "2026-11-01", "amount": 580000, "isDemo": True},
                {"id": "tx_real_1", "date": "2026-11-02", "amount": 12990, "isDemo": False},
            ],
            "demoCleared": False,
            "lastUpdated": "2026-11-02T10:00:00Z",
        }
        state_cleaned = {
            "transactions": [
                {"id": "tx_real_2", "date": "2026-11-02", "amount": 8500, "isDemo": False},
            ],
            "demoCleared": False,  # Incluso si el flag no venía explícito pero ya no tiene demos
            "lastUpdated": "2026-11-02T10:05:00Z",
        }

        merged = server.merge_family_states(state_with_demo, state_cleaned)
        self.assertTrue(merged["demoCleared"])
        ids = [t["id"] for t in merged["transactions"]]
        self.assertNotIn("tx_demo_1", ids)
        self.assertCountEqual(ids, ["tx_real_1", "tx_real_2"])

    def test_monthly_budgets_and_fixed_templates_merge(self):
        """Presupuestos mensuales ganan por updatedAt y plantillas fijas se unen por id."""
        state_a = {
            "monthlyBudgets": {
                "2026-11": {
                    "incomeTarget": 2350000,
                    "savingsGoal": 250000,
                    "categories": {"supermercado": 420000},
                    "updatedAt": "2026-11-01T10:00:00Z",
                }
            },
            "fixedTemplates": [
                {"id": "fix_arriendo", "name": "Arriendo", "estimatedAmount": 580000, "updatedAt": "2026-11-01T08:00:00Z"},
                {"id": "fix_jardin", "name": "Jardín Infantil", "estimatedAmount": 280000},
            ],
            "transactions": [],
            "demoCleared": True,
            "lastUpdated": "2026-11-01T10:00:00Z",
        }
        state_b = {
            "monthlyBudgets": {
                "2026-11": {
                    "incomeTarget": 2500000,
                    "savingsGoal": 300000,
                    "categories": {"supermercado": 460000},
                    "updatedAt": "2026-11-02T09:00:00Z",
                },
                "2026-10": {
                    "incomeTarget": 2350000,
                    "savingsGoal": 250000,
                    "categories": {"supermercado": 400000},
                    "updatedAt": "2026-10-01T09:00:00Z",
                },
            },
            "fixedTemplates": [
                {"id": "fix_arriendo", "name": "Arriendo UF", "estimatedAmount": 595000, "updatedAt": "2026-11-02T08:00:00Z"},
                {"id": "fix_seguro", "name": "Seguro Auto", "estimatedAmount": 45000},
            ],
            "transactions": [],
            "demoCleared": True,
            "lastUpdated": "2026-11-02T09:00:00Z",
        }

        merged_ab = server.merge_family_states(state_a, state_b)
        merged_ba = server.merge_family_states(state_b, state_a)

        self.assertEqual(merged_ab["monthlyBudgets"]["2026-11"]["savingsGoal"], 300000)
        self.assertEqual(merged_ab["monthlyBudgets"]["2026-11"]["categories"]["supermercado"], 460000)
        self.assertIn("2026-10", merged_ab["monthlyBudgets"])

        tpl_map = {t["id"]: t for t in merged_ab["fixedTemplates"]}
        self.assertEqual(set(tpl_map.keys()), {"fix_arriendo", "fix_jardin", "fix_seguro"})
        self.assertEqual(tpl_map["fix_arriendo"]["estimatedAmount"], 595000)
        self.assertEqual(merged_ab["fixedTemplates"], merged_ba["fixedTemplates"])

    def test_patrimony_vault_tombstones_and_family_config_merge(self):
        """La Bóveda de Patrimonio (Cripto/Binance y Fondo de Emergencia) y familyConfig se fusionan por updatedAt y respetan tombstones."""
        state_mac = {
            "familyConfig": {
                "coupleNames": "Mauricio & Marie",
                "wifeName": "Marie",
                "monthlyIncomeTarget": 2600000,
                "monthlySavingsGoal": 350000,
                "updatedAt": "2026-11-07T20:00:00Z",
            },
            "patrimonyItems": [
                {
                    "id": "pat_btc_binance",
                    "name": "Bitcoin (BTC) — Reserva Largo Plazo",
                    "amountCLP": 5000000,
                    "category": "crypto_hold",
                    "institution": "Binance",
                    "owner": "el",
                    "createdAt": "2026-11-07T18:00:00Z",
                    "updatedAt": "2026-11-07T19:00:00Z",
                },
                {
                    "id": "pat_old_dap",
                    "name": "DAP Antiguo",
                    "amountCLP": 800000,
                    "category": "investment",
                    "createdAt": "2026-10-01T10:00:00Z",
                    "updatedAt": "2026-10-01T10:00:00Z",
                },
            ],
            "deletedPatrimonyIds": {},
            "transactions": [],
            "demoCleared": True,
            "lastUpdated": "2026-11-07T20:00:00Z",
        }

        state_iphone = {
            "familyConfig": {
                "coupleNames": "Mauricio & Marie",
                "wifeName": "Marie",
                "monthlyIncomeTarget": 2350000,
                "monthlySavingsGoal": 250000,
                "updatedAt": "2026-11-01T10:00:00Z",
            },
            "patrimonyItems": [
                {
                    "id": "pat_btc_binance",
                    "name": "Bitcoin (BTC) — Reserva Largo Plazo",
                    "amountCLP": 5250000,
                    "category": "crypto_hold",
                    "institution": "Binance",
                    "owner": "el",
                    "createdAt": "2026-11-07T18:00:00Z",
                    "updatedAt": "2026-11-07T21:00:00Z",
                },
                {
                    "id": "pat_emergency",
                    "name": "Fondo de Emergencia Familiar",
                    "amountCLP": 1500000,
                    "category": "emergency_fund",
                    "institution": "Banco de Chile",
                    "owner": "ambos",
                    "createdAt": "2026-11-07T21:05:00Z",
                    "updatedAt": "2026-11-07T21:05:00Z",
                },
            ],
            "deletedPatrimonyIds": {
                "pat_old_dap": "2026-11-07T21:10:00Z",
            },
            "transactions": [],
            "demoCleared": True,
            "lastUpdated": "2026-11-07T21:10:00Z",
        }

        merged_ab = server.merge_family_states(state_mac, state_iphone)
        merged_ba = server.merge_family_states(state_iphone, state_mac)

        # familyConfig más reciente gana sin importar el orden
        self.assertEqual(merged_ab["familyConfig"]["monthlyIncomeTarget"], 2600000)
        self.assertEqual(merged_ab["familyConfig"]["monthlySavingsGoal"], 350000)
        self.assertEqual(merged_ab["familyConfig"], merged_ba["familyConfig"])

        # patrimonyItems respeta tombstones y se queda con el monto más reciente de BTC ($5.250.000)
        pat_ids = [p["id"] for p in merged_ab["patrimonyItems"]]
        self.assertNotIn("pat_old_dap", pat_ids)
        self.assertCountEqual(pat_ids, ["pat_btc_binance", "pat_emergency"])
        btc_item = next(p for p in merged_ab["patrimonyItems"] if p["id"] == "pat_btc_binance")
        self.assertEqual(btc_item["amountCLP"], 5250000)
        self.assertEqual(merged_ab["patrimonyItems"], merged_ba["patrimonyItems"])

    def test_lww_tombstone_resurrection_and_iso_normalization(self):
        """Verifica resurrección LWW-Element-Set (updatedAt > deletedAt) y normalización cronológica ISO (.sssZ vs Z)."""
        # 1. Normalización ISO: 21:00:00.999Z es posterior a 21:00:00Z (aunque en ASCII 'Z' > '.')
        state_sec = {
            "transactions": [
                {
                    "id": "tx_iso",
                    "date": "2026-11-14",
                    "type": "expense",
                    "amount": 10000,
                    "note": "Sin milisegundos",
                    "updatedAt": "2026-11-14T21:00:00Z",
                }
            ],
            "demoCleared": True,
        }
        state_ms = {
            "transactions": [
                {
                    "id": "tx_iso",
                    "date": "2026-11-14",
                    "type": "expense",
                    "amount": 15000,
                    "note": "Con 999 milisegundos (más reciente)",
                    "updatedAt": "2026-11-14T21:00:00.999Z",
                }
            ],
            "demoCleared": True,
        }
        merged_iso_ab = server.merge_family_states(state_sec, state_ms)
        merged_iso_ba = server.merge_family_states(state_ms, state_sec)
        self.assertEqual(merged_iso_ab["transactions"][0]["amount"], 15000)
        self.assertEqual(merged_iso_ba["transactions"][0]["amount"], 15000)

        # 2. Resurrección LWW: un movimiento/plantilla restaurado con updatedAt > deletedAt sobrevive y limpia el tombstone
        state_old_delete = {
            "transactions": [],
            "deletedTransactionIds": {"tx_resurrect": "2026-11-14T10:00:00.000Z"},
            "fixedTemplates": [],
            "deletedFixedTemplateIds": {"fix_pac_augustar": "2026-11-14T10:00:00.000Z"},
            "demoCleared": True,
        }
        state_undo_later = {
            "transactions": [
                {
                    "id": "tx_resurrect",
                    "date": "2026-11-14",
                    "type": "expense",
                    "amount": 29990,
                    "updatedAt": "2026-11-14T10:05:00.000Z",
                }
            ],
            "deletedTransactionIds": {},
            "fixedTemplates": [
                {
                    "id": "fix_pac_augustar",
                    "name": "PAC Seguros",
                    "estimatedAmount": 49825,
                    "updatedAt": "2026-11-14T10:05:00.000Z",
                }
            ],
            "deletedFixedTemplateIds": {},
            "demoCleared": True,
        }
        merged_res = server.merge_family_states(state_old_delete, state_undo_later)
        self.assertEqual([t["id"] for t in merged_res["transactions"]], ["tx_resurrect"])
        self.assertNotIn("tx_resurrect", merged_res["deletedTransactionIds"])
        self.assertEqual([f["id"] for f in merged_res["fixedTemplates"]], ["fix_pac_augustar"])
        self.assertNotIn("fix_pac_augustar", merged_res["deletedFixedTemplateIds"])

    def test_codebase_audit_invariants(self):
        """Verifica que todos los hallazgos de la auditoría técnica (Fase 1 y 2) estén corregidos en el código."""
        root_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

        with open(os.path.join(root_dir, "src", "app.js"), "r", encoding="utf-8") as f:
            app_js = f.read()
        self.assertNotIn("formatMonthLabel(", app_js)
        self.assertIn("getMonthNameLabel(res.clonedFrom)", app_js)
        self.assertIn("btn.dataset.msgKind || btn.dataset.msgType", app_js)
        self.assertIn("finanzas:state-merged", app_js)
        self.assertIn("setupAutoOnlineSync(", app_js)
        self.assertIn("renderPatrimonyVaultSection(", app_js)
        self.assertIn("preset-patrimony-btc", app_js)
        self.assertIn("export-json-backup", app_js)
        self.assertIn("clearDemoTransactions(appState)", app_js)
        self.assertNotIn("api.qrserver.com", app_js)
        self.assertNotIn("192.168.100.84", app_js)
        self.assertNotIn("Gemini 3.8", app_js)

        with open(os.path.join(root_dir, "src", "services", "storage.js"), "r", encoding="utf-8") as f:
            storage_js = f.read()
        self.assertIn("deletedPatrimonyIds", storage_js)
        self.assertIn("patrimonyItems", storage_js)
        self.assertIn("exportStateToJsonString", storage_js)
        self.assertIn("importStateFromJsonString", storage_js)
        self.assertIn("normIso(", storage_js)
        self.assertIn("isCloudStaticHost(", storage_js)
        self.assertIn("X-Family-Pin", storage_js)

        with open(os.path.join(root_dir, "src", "services", "reconciler.js"), "r", encoding="utf-8") as f:
            reconciler_js = f.read()
        self.assertIn("matchFixedTemplateFromStatementRow", reconciler_js)
        self.assertIn("_occ", reconciler_js)
        self.assertNotIn("00-138-06824-00", reconciler_js)
        self.assertNotIn("00-000-44220-49", reconciler_js)

        with open(os.path.join(root_dir, "src", "services", "geminiScanner.js"), "r", encoding="utf-8") as f:
            gemini_js = f.read()
        self.assertIn("@google/genai@3.2.0", gemini_js)
        self.assertIn("gemini-4-hydrogen", gemini_js)
        self.assertIn("store: false", gemini_js)

        with open(os.path.join(root_dir, "src", "services", "excelExport.js"), "r", encoding="utf-8") as f:
            excel_js = f.read()
        self.assertIn("sanitizeSpreadsheetText(", excel_js)

        with open(os.path.join(root_dir, "index.html"), "r", encoding="utf-8") as f:
            index_html = f.read()
        self.assertIn("xlsx-0.20.3", index_html)
        self.assertIn('name="referrer" content="no-referrer"', index_html)

        with open(os.path.join(root_dir, "google-sheets-sync", "Code.gs"), "r", encoding="utf-8") as f:
            code_gs = f.read()
        self.assertIn("deletedPatrimonyIds", code_gs)
        self.assertIn("patrimonyItems", code_gs)
        self.assertIn("DB_CHUNK_SIZE_ = 40000", code_gs)
        self.assertIn("sanitizeCell_(", code_gs)
        self.assertIn("isPinValid_(", code_gs)

        # Verificar sintaxis JavaScript real de todos los módulos frontend con JavaScriptCore (si está disponible)
        jsc_path = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc"
        if os.path.exists(jsc_path):
            import re
            import subprocess

            js_files = [
                os.path.join(root_dir, "src", "data", "defaults.js"),
                os.path.join(root_dir, "src", "domain", "financialEngine.js"),
                os.path.join(root_dir, "src", "services", "reconciler.js"),
                os.path.join(root_dir, "src", "services", "storage.js"),
                os.path.join(root_dir, "src", "services", "geminiScanner.js"),
                os.path.join(root_dir, "src", "services", "excelExport.js"),
                os.path.join(root_dir, "src", "services", "smartInput.js"),
                os.path.join(root_dir, "src", "app.js"),
                os.path.join(root_dir, "sw.js"),
                os.path.join(root_dir, "google-sheets-sync", "Code.gs"),
            ]
            for js_file in js_files:
                with open(js_file, "r", encoding="utf-8") as jf:
                    code = jf.read()
                out_lines = []
                skip_import = False
                for line in code.splitlines():
                    if skip_import:
                        out_lines.append("// " + line)
                        if "from " in line:
                            skip_import = False
                        continue
                    if re.match(r"^\s*import\b", line):
                        out_lines.append("// " + line)
                        if "from " not in line:
                            skip_import = True
                        continue
                    line2 = re.sub(r"^(\s*)export\s+default\s+", r"\1", line)
                    line2 = re.sub(
                        r"^(\s*)export\s+(async\s+function|function|const|let|var|class)\b",
                        r"\1\2",
                        line2,
                    )
                    line2 = re.sub(r"^(\s*)export\s*\{[^}]*\};?", r"\1", line2)
                    out_lines.append(line2)
                clean_code = "\n".join(out_lines)
                runner = f"new Function({json.dumps(clean_code)}); print('OK');"
                res = subprocess.run([jsc_path, "-e", runner], capture_output=True, text=True)
                self.assertEqual(
                    res.returncode,
                    0,
                    f"Syntax error in {js_file}: {res.stdout} {res.stderr}",
                )
                self.assertIn("OK", res.stdout, f"Syntax check failed for {js_file}: {res.stdout}")

    def test_fase3_financial_engine_and_reconciler_behavior(self):
        """Ejecuta pruebas funcionales reales en JavaScriptCore sobre el motor financiero, conciliador y exportador Excel (Fase 3)."""
        jsc_path = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc"
        if not os.path.exists(jsc_path):
            self.skipTest("JavaScriptCore no disponible")

        import re
        import subprocess

        root_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

        def strip_esm(filepath):
            with open(filepath, "r", encoding="utf-8") as f:
                code = f.read()
            out = []
            skip = False
            for line in code.splitlines():
                if skip:
                    if "from " in line:
                        skip = False
                    continue
                if re.match(r"^\s*import\b", line):
                    if "from " not in line:
                        skip = True
                    continue
                l2 = re.sub(r"^(\s*)export\s+default\s+", r"\1", line)
                l2 = re.sub(r"^(\s*)export\s+(async\s+function|function|const|let|var|class)\b", r"\1\2", l2)
                l2 = re.sub(r"^(\s*)export\s*\{[^}]*\};?", r"\1", l2)
                out.append(l2)
            return "\n".join(out)

        defaults_code = strip_esm(os.path.join(root_dir, "src", "data", "defaults.js"))
        engine_code = strip_esm(os.path.join(root_dir, "src", "domain", "financialEngine.js"))
        reconciler_code = strip_esm(os.path.join(root_dir, "src", "services", "reconciler.js"))
        excel_code = strip_esm(os.path.join(root_dir, "src", "services", "excelExport.js"))

        # Evitar colisión de DEFAULT_CATEGORIES entre defaults.js y financialEngine.js en el mismo scope
        engine_code_scoped = engine_code.replace("const DEFAULT_CATEGORIES = FALLBACK_CATEGORIES;", "")

        test_script = f"""
        {defaults_code}
        {engine_code_scoped}
        {reconciler_code}
        {excel_code}

        function assertEq(actual, expected, msg) {{
          if (actual !== expected) {{
            throw new Error(msg + " — esperado: " + JSON.stringify(expected) + ", recibido: " + JSON.stringify(actual));
          }}
        }}

        // 1. A-03.1: Escudo CMR y Cuenta Mujer con reimbursement y loan_given
        const stateCmr = {{
          monthlyBudgets: {{ "2026-11": {{ incomeTarget: 2800000, savingsGoal: 300000, categories: {{}} }} }},
          transactions: [
            {{ id: "t1", date: "2026-11-05", type: "expense", amount: 50000, categoryId: "supermercado", paymentMethod: "cmr_falabella" }},
            {{ id: "t2", date: "2026-11-06", type: "loan_given", amount: 20000, categoryId: "prestamo_encargo", paymentMethod: "cmr_falabella", note: "Cena amigo (Por cobrar)" }},
            {{ id: "t3", date: "2026-11-08", type: "reimbursement", amount: 15000, categoryId: "supermercado", paymentMethod: "cmr_falabella", note: "Devolución compra CMR" }},
            {{ id: "t4", date: "2026-11-02", type: "transfer_wife", amount: 300000, paymentMethod: "bch_ctacte" }},
            {{ id: "t5", date: "2026-11-04", type: "expense", amount: 40000, categoryId: "hija", paymentMethod: "cuenta_mujer" }},
            {{ id: "t6", date: "2026-11-09", type: "reimbursement", amount: 10000, categoryId: "hija", paymentMethod: "cuenta_mujer" }}
          ]
        }};
        const sum1 = calculateMonthlyFinancialSummary(stateCmr, "2026-11", "2026-11-15");
        assertEq(sum1.cmrSpent, 55000, "cmrSpent debe sumar expense+loan_given y restar reimbursement CMR");
        assertEq(sum1.cmrNetReserve, 55000, "cmrNetReserve debe reflejar el neto CMR");
        assertEq(sum1.spentByWife, 30000, "spentByWife debe descontar reembolsos en Cuenta Mujer");
        assertEq(sum1.wifeRemainingBalance, 270000, "wifeRemainingBalance debe ser 270.000");

        const wb1 = buildExcelWorkbookData(stateCmr, "2026-11");
        assertEq(wb1.metrics.cmrShield.cmrSpentThisMonth, 55000, "Excel cmrSpentThisMonth debe coincidir con motor financiero");
        assertEq(wb1.metrics.wifeAccount.spentByWifeThisMonth, 30000, "Excel spentByWifeThisMonth debe coincidir con motor financiero");

        // 2. A-03.4: Libro de préstamos limpia 'TEF DE:' y no pierde cobros en la misma fecha
        const ledger = calculateLoansLedger([
          {{ id: "l1", date: "2026-11-10", createdAt: "2026-11-10T15:00:00Z", type: "loan_collected", amount: 25000, note: "TEF DE: PEDRO SOTO" }},
          {{ id: "l2", date: "2026-11-10", createdAt: "2026-11-10T10:00:00Z", type: "loan_given", amount: 25000, note: "TEF A: PEDRO SOTO" }}
        ]);
        assertEq(ledger.totalOwedToUs, 0, "Préstamo y cobro del mismo día deben saldarse a $0");
        assertEq(ledger.contacts[0].name, "Pedro Soto", "Debe extraer Pedro Soto sin prefijo Tef De");

        // 3. A-03.3: clonePreviousMonthBudget preserva lockedCategories y applyDynamicAnnualSubscriptionsToMonthBudget preserva extraBudgetDelta
        const stateClone = {{
          categories: DEFAULT_CATEGORIES,
          monthlyBudgets: {{
            "2026-10": {{
              incomeTarget: 2800000,
              savingsGoal: 300000,
              categories: {{ supermercado: 500000, vivienda_fijos: 900000, suscripciones_anuales: 120000 }},
              lockedCategories: {{ vivienda_fijos: true }}
            }}
          }},
          annualSubscriptions: [],
          transactions: []
        }};
        clonePreviousMonthBudget(stateClone, "2026-11");
        assertEq(Boolean(stateClone.monthlyBudgets["2026-11"].lockedCategories.vivienda_fijos), true, "Debe conservar pin de vivienda_fijos");
        assertEq(stateClone.monthlyBudgets["2026-11"].categories.suscripciones_anuales, 0, "No debe arrastrar suscripciones_anuales del mes previo si en 2026-11 no vencen");

        // 4. A-04.1, A-04.3, A-04.4, A-04.5: Conciliador CSV con comillas, neighborBefore objeto, medio de pago y Vías SpA
        const csvQuoted = 'Fecha,Descripcion,Cargo,Abono\\n10/11/2026,"COMPRA SUPERMERCADO LIDER","$12,500","0"\\n11/11/2026,"FARMACIA CRUZ VERDE","$8,900","0"';
        const parsedCsv = parseBankStatementText(csvQuoted, "2026-11", "cmr_falabella");
        assertEq(parsedCsv.length, 2, "Debe parsear 2 filas CSV con comillas");
        assertEq(parsedCsv[0].amount, 12500, "Debe parsear $12,500 como 12500");
        assertEq(parsedCsv[1].neighborBefore.date, "2026-11-10", "neighborBefore debe exponer .date");
        assertEq(parsedCsv[1].neighborBefore.amount, 12500, "neighborBefore debe exponer .amount");

        // No cruzar gasto en efectivo con compra CMR 4 días después
        const recMismatchPm = reconcileStatementRows(
          [{{ date: "2026-11-10", description: "TIENDA X", amount: 20500, flow: "out", paymentMethod: "cmr_falabella" }}],
          [{{ id: "tx_cash", date: "2026-11-06", type: "expense", amount: 20000, paymentMethod: "efectivo", note: "Feria efectivo" }}],
          "Marie",
          [{{ id: "tx_cash", date: "2026-11-06", type: "expense", amount: 20000, paymentMethod: "efectivo", note: "Feria efectivo" }}]
        );
        assertEq(recMismatchPm[0].status, "forgotten_new", "Un gasto en efectivo de hace 4 días no debe absorber una compra en CMR");

        // Re-conciliación Vías SpA neutraliza traspasos a socios aunque la factura ya esté en el historial
        const viasSettlement = calculateViasInvoiceSettlement(1190000, {{ gabriel: true, natalia: true, daniel: true }});
        const existingViasTx = {{
          id: "tx_vias_done",
          date: "2026-11-05",
          type: "income",
          amount: viasSettlement.netCashForUser,
          grossInvoiceAmount: 1190000,
          viasPaidSiblings: {{ gabriel: true, natalia: true, daniel: true }},
          note: "Abono Vías SpA (Factura Vías SpA)"
        }};
        const secondUploadRows = reconcileStatementRows(
          [
            {{ date: "2026-11-06", description: "Traspaso A: Gabriel Socio", amount: viasSettlement.gabrielShare, flow: "out", paymentMethod: "bch_ctacte" }}
          ],
          [existingViasTx],
          "Marie",
          [existingViasTx]
        );
        assertEq(secondUploadRows[0].status, "internal", "El pago al socio debe seguir neutralizado como internal en una segunda cartola");
        assertEq(secondUploadRows[0].internalType, "vias_shareholder_payout", "Debe marcarse como vias_shareholder_payout");

        print("FASE3_OK");
        """

        res = subprocess.run([jsc_path, "-e", test_script], capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, f"Error en pruebas Fase 3 JSC: {res.stdout} {res.stderr}")
        self.assertIn("FASE3_OK", res.stdout)

    def test_code_gs_gmail_and_apple_pay_automation(self):
        """Valida en JavaScriptCore el lector determinista de correos Gmail (11 formatos) y el webhook Apple Pay con deduplicación."""
        jsc_path = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc"
        if not os.path.exists(jsc_path):
            self.skipTest("JavaScriptCore no disponible")

        import subprocess

        root_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        with open(os.path.join(root_dir, "google-sheets-sync", "Code.gs"), "r", encoding="utf-8") as f:
            code_gs = f.read()

        test_script = f"""
        {code_gs}

        function assertEq(actual, expected, msg) {{
          if (actual !== expected) {{
            throw new Error(msg + " — esperado: " + JSON.stringify(expected) + ", recibido: " + JSON.stringify(actual));
          }}
        }}

        // 1. Parseo de montos CLP en formatos chilenos, Apple US y Apple Pay iOS
        assertEq(parseClpAmountGas_("$15.990"), 15990, "CLP con puntos");
        assertEq(parseClpAmountGas_("15.990,00"), 15990, "Apple Pay iOS con decimales coma");
        assertEq(parseClpAmountGas_("$89,990"), 89990, "Recibo Apple con coma de miles");
        assertEq(parseClpAmountGas_("15990.00"), 15990, "Monto con .00 decimal");
        assertEq(parseClpAmountGas_(1212820), 1212820, "Monto numérico directo");

        var baseState = ensureBaseStateGas_({{
          familyConfig: {{ husbandName: "Mauricio", wifeName: "Marie" }},
          fixedTemplates: [
            {{ id: "fix_arriendo", name: "Arriendo Departamento", categoryId: "vivienda_fijos", estimatedAmount: 1212820, defaultPaymentMethod: "bch_ctacte" }},
            {{ id: "fix_luz", name: "Luz (Enel)", categoryId: "vivienda_fijos", estimatedAmount: 35000, defaultPaymentMethod: "bch_ctacte" }},
            {{ id: "fix_agua", name: "Agua (Aguas Andinas)", categoryId: "vivienda_fijos", estimatedAmount: 22000, defaultPaymentMethod: "bch_ctacte" }},
            {{ id: "fix_khipu_servicios", name: "Plan Celular Marie — WOM", categoryId: "vivienda_fijos", estimatedAmount: 11595, defaultPaymentMethod: "bch_vista" }},
            {{ id: "fix_tag_autopistas", name: "Autopistas TAG (Unired)", categoryId: "transporte", estimatedAmount: 45000, defaultPaymentMethod: "cmr_falabella" }},
            {{ id: "fix_sub_netflix", name: "Netflix", categoryId: "suscripciones", estimatedAmount: 13250, defaultPaymentMethod: "bch_ctacte" }},
            {{ id: "fix_sub_gemini_ultra", name: "Google AI Ultra (20 TB)", categoryId: "suscripciones", estimatedAmount: 89990, defaultPaymentMethod: "bch_vista" }},
            {{ id: "fix_sub_icloud", name: "Apple iCloud+ 2 TB", categoryId: "suscripciones", estimatedAmount: 10990, defaultPaymentMethod: "bch_vista" }},
            {{ id: "fix_sub_imou", name: "Cámara Bebé Imou", categoryId: "suscripciones", estimatedAmount: 9990, defaultPaymentMethod: "bch_vista" }},
            {{ id: "fix_sub_paramount", name: "Paramount+", categoryId: "suscripciones", estimatedAmount: 5690, defaultPaymentMethod: "bch_vista" }},
            {{ id: "fix_sub_megago", name: "Mega GO", categoryId: "suscripciones", estimatedAmount: 4490, defaultPaymentMethod: "bch_vista" }},
            {{ id: "fix_sub_fundacion_rosas", name: "Fundación Las Rosas", categoryId: "suscripciones", estimatedAmount: 5000, defaultPaymentMethod: "cmr_falabella" }}
          ],
          learnedContacts: {{
            "encargos familia": {{ flow: "out", txType: "loan_given", loanPerson: "Mamá" }}
          }},
          transactions: [],
          deletedTransactionIds: {{}}
        }}, "2026-12-06T12:00:00.000Z");

        // 2. Banco de Chile — Cargo en Cuenta (Arriendo + Netflix + Cuenta FAN ****2049)
        var cArriendo = parseBankEmailToCandidatesGas_(
          "Cargo en Cuenta",
          "enviodigital@bancochile.cl",
          "2026-12-05",
          "<p>Te informamos que se ha realizado una compra por $1.212.820 con cargo a Cuenta ****2400 en OtrosPagoscom el 05/12/2026 a las 10:12.</p>",
          "msg_arriendo_1",
          baseState
        );
        assertEq(cArriendo.length, 1, "Debe detectar Cargo en Cuenta Arriendo");
        assertEq(cArriendo[0].amount, 1212820, "Monto arriendo");
        assertEq(cArriendo[0].paymentMethod, "bch_ctacte", "Cuenta ****2400 -> bch_ctacte");
        assertEq(cArriendo[0].fixedTemplateId, "fix_arriendo", "Debe enlazar fix_arriendo");

        var cNetflix = parseBankEmailToCandidatesGas_(
          "Cargo en Cuenta",
          "enviodigital@bancochile.cl",
          "2026-12-23",
          "Se ha realizado una compra por $13.250 con cargo a Cuenta ****2400 en NETFLIX.COM el 23/12/2026.",
          "msg_netflix_1",
          baseState
        );
        assertEq(cNetflix[0].fixedTemplateId, "fix_sub_netflix", "Debe enlazar fix_sub_netflix");
        assertEq(cNetflix[0].categoryId, "suscripciones", "Categoría suscripciones");

        // 3. Banco de Chile — Ignorar Transferencia entre Mis Cuentas
        var cSelf = parseBankEmailToCandidatesGas_(
          "Transferencia entre Mis Cuentas",
          "serviciodetransferencias@bancochile.cl",
          "2026-12-06",
          "Monto $150.000 entre tus cuentas",
          "msg_self_1",
          baseState
        );
        assertEq(cSelf.length, 0, "Traspaso entre cuentas propias debe ignorarse");

        // 4. Banco de Chile — Pago Tarjeta CMR y Khipu WOM
        var cCmrPay = parseBankEmailToCandidatesGas_(
          "Transferencias de Fondos a Tarjeta Cmr",
          "serviciodetransferencias@bancochile.cl",
          "2026-12-05",
          "Comprobante Monto $339.960 Fecha 05/12/2026 Cuenta Corriente",
          "msg_cmr_1",
          baseState
        );
        assertEq(cCmrPay[0].type, "cmr_payment", "Pago CMR debe ser cmr_payment");
        assertEq(cCmrPay[0].amount, 339960, "Monto pago CMR");

        var cKhipu = parseBankEmailToCandidatesGas_(
          "Transferencias de Fondos a Khipu Clbs F",
          "serviciodetransferencias@bancochile.cl",
          "2026-12-04",
          "Monto $11.595 Fecha 04/12/2026 Cuenta FAN Mensaje Pago WOM SpA Por tu seguridad no compartas claves",
          "msg_khipu_1",
          baseState
        );
        assertEq(cKhipu[0].fixedTemplateId, "fix_khipu_servicios", "Khipu WOM -> fix_khipu_servicios");
        assertEq(cKhipu[0].paymentMethod, "bch_vista", "Cuenta FAN -> bch_vista");

        // 5. Banco de Chile — Transferencia a Terceros (Marie vs Encargo reembolsable Mamá)
        var cMarie = parseBankEmailToCandidatesGas_(
          "Transferencia a Terceros",
          "serviciodetransferencias@bancochile.cl",
          "2026-12-06",
          "Monto $250.000 Destino Nombre y Apellido Marie Elise Rut 17.000.000-0 Origen Tipo de Cuenta Cuenta Corriente Nº de Cuenta 00-000-2400 Mensaje mes casa Fecha y Hora: 06/12/2026",
          "msg_tef_marie",
          baseState
        );
        assertEq(cMarie[0].type, "transfer_wife", "Transferencia a Marie -> transfer_wife");

        var cLoanMama = parseBankEmailToCandidatesGas_(
          "Transferencia a Terceros",
          "serviciodetransferencias@bancochile.cl",
          "2026-12-06",
          "Monto $48.000 Destino Nombre y Apellido Soluciones Estructurales SpA Rut 76.000.000-1 Origen Tipo de Cuenta Cuenta Vista Nº de Cuenta 00-000-20-49 Mensaje materiales Fecha y Hora: 06/12/2026",
          "msg_tef_mama",
          baseState
        );
        assertEq(cLoanMama[0].type, "loan_given", "Transferencia encargo Mamá -> loan_given");
        assertEq(cLoanMama[0].loanPerson, "Mamá", "Debe asignar Mamá como deudor");
        assertEq(cLoanMama[0].paymentMethod, "bch_vista", "Cuenta Vista 20-49 -> bch_vista");

        // 6. Banco BICE Nómina (fin de mes -> budgetMonth mes siguiente) + Itaú Empresas (Bono/Anticipo Vías SpA) + Apple + Google Play + Flow + VirtualPOS + Unired + Sencillito
        var cBice = parseBankEmailToCandidatesGas_(
          "Orden de Pago por Nómina",
          "biceinforma@bancobice.cl",
          "2026-11-30",
          "Se ha procesado pago Monto: 1.150.807 Fecha de Pago: 30-11-2026",
          "msg_bice_1",
          baseState
        );
        assertEq(cBice[0].type, "income", "Nómina BICE -> income");
        assertEq(cBice[0].amount, 1150807, "Monto saldo líquido nómina");
        assertEq(cBice[0].budgetMonth, "2026-12", "Nómina día 30/11 debe imputarse al presupuesto de 2026-12");

        var cBiceDec = parseBankEmailToCandidatesGas_(
          "Orden de Pago por Nómina",
          "biceinforma@bancobice.cl",
          "2026-12-30",
          "Se ha procesado pago Monto: 1.150.807 Fecha de Pago: 30-12-2026",
          "msg_bice_dec",
          baseState
        );
        assertEq(cBiceDec[0].budgetMonth, "2027-01", "Nómina 30/12 debe cruzar de año hacia 2027-01");

        var cItauBono = parseBankEmailToCandidatesGas_(
          "Comprobante de Transferencia a Terceros",
          "itauempresas@itau.cl",
          "2026-12-04",
          "Comprobante de transferencia a terceros Hola Mauricio, adjuntamos el detalle de la transferencia realizada por VIAS SPA . Monto de transferencia $ 650.000 Mensaje de VIAS SPA: Bono Datos de Mauricio Destinatario: Mauricio Banco: Banco de Chile Fecha de la transacción: 04/12/2026 - 18:25:40",
          "msg_itau_bono",
          baseState
        );
        assertEq(cItauBono.length, 1, "Debe detectar transferencia entrante Itaú Empresas");
        assertEq(cItauBono[0].type, "income", "Itaú Empresas VIAS SPA -> income");
        assertEq(cItauBono[0].amount, 650000, "Monto Bono $650.000");
        assertEq(cItauBono[0].categoryId, "ingreso_extra", "Bono/Incentivo -> ingreso_extra");
        assertEq(cItauBono[0].date, "2026-12-04", "Fecha Itaú 04/12/2026");

        var cItauAnticipo = parseBankEmailToCandidatesGas_(
          "Comprobante de Transferencia a Terceros",
          "itauempresas@itau.cl",
          "2026-12-15",
          "Comprobante de transferencia a terceros realizada por VIAS SPA. Monto de transferencia $ 800.000 Mensaje de VIAS SPA: Anticipo quincena Datos de Mauricio Fecha de la transacción: 15/12/2026 - 12:00:00",
          "msg_itau_ant",
          baseState
        );
        assertEq(cItauAnticipo[0].categoryId, "ingreso_sueldo", "Anticipo quincena VIAS SPA -> ingreso_sueldo");

        var cApUltra = parseBankEmailToCandidatesGas_(
          "Tu recibo de Apple",
          "no_reply@email.apple.com",
          "2026-12-05",
          "FECHA DEL RECIBO 5 de diciembre de 2026 Google One 20 TB TOTAL $89,990",
          "msg_ap_1",
          baseState
        );
        assertEq(cApUltra[0].fixedTemplateId, "fix_sub_gemini_ultra", "Apple $89.990 -> fix_sub_gemini_ultra");
        assertEq(cApUltra[0].date, "2026-12-05", "Fecha español -> ISO");

        var cApIcloud = parseBankEmailToCandidatesGas_(
          "Tu recibo de Apple",
          "no_reply@email.apple.com",
          "2026-12-02",
          "Factura 1 de diciembre de 2026 iCloud+ con 2 TB (mensual) $10.990 Subtotal $9.235 IVA (19%) $1.755 Visa •••• 9054 $10.990",
          "msg_ap_2",
          baseState
        );
        assertEq(cApIcloud[0].amount, 10990, "Recibo Apple con Subtotal+IVA debe tomar total $10.990 y NO Subtotal $9.235");
        assertEq(cApIcloud[0].fixedTemplateId, "fix_sub_icloud", "Apple $10.990 -> fix_sub_icloud");
        assertEq(cApIcloud[0].date, "2026-12-01", "Fecha Factura 1 de diciembre -> 2026-12-01");

        var cApImou = parseBankEmailToCandidatesGas_(
          "Tu recibo de Apple",
          "no_reply@email.apple.com",
          "2026-12-14",
          "Suscripción App Store TOTAL $9.990",
          "msg_ap_3",
          baseState
        );
        assertEq(cApImou[0].fixedTemplateId, "fix_sub_imou", "Apple $9.990 -> fix_sub_imou sin confundir con iCloud $10.990");

        var cGplay = parseBankEmailToCandidatesGas_(
          "El recibo de tu pedido de Google Play",
          "googleplay-noreply@google.com",
          "2026-12-11",
          "Paramount+ Mensual Total: $5.690",
          "msg_gp_1",
          baseState
        );
        assertEq(cGplay[0].fixedTemplateId, "fix_sub_paramount", "Google Play -> fix_sub_paramount");

        var cFlow = parseBankEmailToCandidatesGas_(
          "Aviso de pago automático - Flow",
          "info@flow.cl",
          "2026-12-22",
          "Concepto: Suscripcion Mega GO Nº Orden 123 Monto: 4.490 CLP Fecha y hora: 22-12-2026 08:10",
          "msg_flow_1",
          baseState
        );
        assertEq(cFlow[0].fixedTemplateId, "fix_sub_megago", "Flow -> fix_sub_megago");

        var cVpos = parseBankEmailToCandidatesGas_(
          "Comprobante de pago",
          "no-reply@virtualpos.info",
          "2026-12-22",
          "Con fecha 22/12/2026 hemos procesado un pago por $5.000 entregado a Fundacion Las Rosas, gracias.",
          "msg_vp_1",
          baseState
        );
        assertEq(cVpos[0].fixedTemplateId, "fix_sub_fundacion_rosas", "VirtualPOS -> fix_sub_fundacion_rosas");

        var cUnired = parseBankEmailToCandidatesGas_(
          "Comprobante de Pago",
          "comprobante@unired.pagototal.cl",
          "2026-12-04",
          "Detalle Autopistas TOTAL PAGADO: $30.796",
          "msg_un_1",
          baseState
        );
        assertEq(cUnired[0].fixedTemplateId, "fix_tag_autopistas", "Unired -> fix_tag_autopistas");

        var cSenc = parseBankEmailToCandidatesGas_(
          "Tu comprobante Sencillito.com",
          "no-reply@sencillito.com",
          "2026-12-10",
          "Resumen Cuenta Vista 20-49 Empresa ENEL DISTRIBUCION Cliente 123456-7 $34.200 Id Trx: 9001 Empresa AGUAS ANDINAS Cliente 987654-3 $21.500 Id Trx: 9002",
          "msg_sen_1",
          baseState
        );
        assertEq(cSenc.length, 2, "Sencillito debe desglosar 2 cuentas");
        assertEq(cSenc[0].fixedTemplateId, "fix_luz", "Ítem 1 Sencillito -> fix_luz");
        assertEq(cSenc[1].fixedTemplateId, "fix_agua", "Ítem 2 Sencillito -> fix_agua");

        // 7. Apple Pay instantáneo + Deduplicación contra Gmail Cargo en Cuenta al día siguiente
        var ap1 = processApplePayPayload_(
          baseState,
          {{ action: "APPLE_PAY", amount: "$18.450", merchant: "Jumbo Bilbao", card: "Cuenta FAN ****2049", author: "el", date: "2026-12-06" }},
          "2026-12-06T18:30:00.000Z"
        );
        assertEq(ap1.status, "ok", "Apple Pay ok");
        assertEq(ap1.added, true, "Apple Pay agrega gasto nuevo");
        assertEq(ap1.transaction.paymentMethod, "bch_vista", "Apple Pay FAN -> bch_vista");
        assertEq(ap1.transaction.categoryId, "supermercado", "Jumbo -> supermercado");
        assertEq(ap1.transaction.reconciled, false, "Apple Pay entra inicialmente como no conciliado");
        assertEq(baseState.transactions.length, 1, "1 transacción en estado");

        // Llega el correo de Banco de Chile al día siguiente por la misma compra de $18.450
        var cJumboMail = parseBankEmailToCandidatesGas_(
          "Cargo en Cuenta",
          "enviodigital@bancochile.cl",
          "2026-12-07",
          "Se ha realizado una compra por $18.450 con cargo a Cuenta ****2049 en JUMBO BILBAO el 07/12/2026.",
          "msg_jumbo_bch",
          baseState
        );
        var dedupRes = integrateAutoTransactionGas_(baseState, cJumboMail[0], "2026-12-07T09:00:00.000Z");
        assertEq(dedupRes.added, false, "Correo bancario NO debe duplicar gasto ya registrado por Apple Pay");
        assertEq(dedupRes.matchedExisting, true, "Debe calzar con el gasto Apple Pay existente");
        assertEq(baseState.transactions.length, 1, "Sigue habiendo solo 1 transacción");
        assertEq(baseState.transactions[0].reconciled, true, "El gasto Apple Pay pasa automáticamente a conciliado");

        // 8. Recibo de comercio (Google Play puntual) + Cargo en Cuenta Banco de Chile -> NO duplica
        var cMovieGp = parseBankEmailToCandidatesGas_(
          "El recibo de tu pedido de Google Play",
          "googleplay-noreply@google.com",
          "2026-12-08",
          "Alquiler Película 4K Total: $3.990",
          "msg_movie_gp",
          baseState
        );
        var rMovie1 = integrateAutoTransactionGas_(baseState, cMovieGp[0], "2026-12-08T20:00:00.000Z");
        assertEq(rMovie1.added, true, "Recibo Google Play puntual se agrega");

        var cMovieBch = parseBankEmailToCandidatesGas_(
          "Cargo en Cuenta",
          "enviodigital@bancochile.cl",
          "2026-12-08",
          "Se ha realizado una compra por $3.990 con cargo a Cuenta ****2049 en GOOGLE *PLAY el 08/12/2026.",
          "msg_movie_bch",
          baseState
        );
        var rMovie2 = integrateAutoTransactionGas_(baseState, cMovieBch[0], "2026-12-08T20:02:00.000Z");
        assertEq(rMovie2.added, false, "Cargo bancario del mismo recibo Google Play no debe duplicarse");
        assertEq(baseState.transactions.length, 2, "Total acumulado = 2 transacciones");

        // 9. Dos viajes Uber distintos del mismo monto el mismo día (2 avisos bancarios con distinto msgId) -> SÍ conserva ambos
        var cUber1 = parseBankEmailToCandidatesGas_(
          "Cargo en Cuenta",
          "enviodigital@bancochile.cl",
          "2026-12-09",
          "Se ha realizado una compra por $4.500 con cargo a Cuenta ****2049 en UBER TRIP el 09/12/2026.",
          "msg_uber_ida",
          baseState
        );
        var cUber2 = parseBankEmailToCandidatesGas_(
          "Cargo en Cuenta",
          "enviodigital@bancochile.cl",
          "2026-12-09",
          "Se ha realizado una compra por $4.500 con cargo a Cuenta ****2049 en UBER TRIP el 09/12/2026.",
          "msg_uber_vuelta",
          baseState
        );
        var rU1 = integrateAutoTransactionGas_(baseState, cUber1[0], "2026-12-09T09:00:00.000Z");
        var rU2 = integrateAutoTransactionGas_(baseState, cUber2[0], "2026-12-09T19:00:00.000Z");
        assertEq(rU1.added, true, "Primer Uber se agrega");
        assertEq(rU2.added, true, "Segundo Uber del mismo precio con distinto msgId también se conserva");
        assertEq(baseState.transactions.length, 4, "Total acumulado = 4 transacciones");

        // 10. Apple Pay desde el iPhone de Marie con CMR
        var apMarie = processApplePayPayload_(
          baseState,
          {{ action: "APPLE_PAY", amount: "24.990,00", merchant: "Farmacias Cruz Verde", card: "CMR Mastercard", author: "ella", date: "2026-12-09" }},
          "2026-12-09T20:15:00.000Z"
        );
        assertEq(apMarie.added, true, "Apple Pay de Marie se agrega");
        assertEq(apMarie.transaction.author, "ella", "Autor = ella");
        assertEq(apMarie.transaction.paymentMethod, "cmr_falabella", "Tarjeta CMR detectada");
        assertEq(apMarie.transaction.categoryId, "salud_farmacia", "Cruz Verde -> salud_farmacia");

        print("CODE_GS_AUTOMATION_OK");
        """

        res = subprocess.run([jsc_path, "-e", test_script], capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, f"Error en pruebas Code.gs JSC: {res.stdout} {res.stderr}")
        self.assertIn("CODE_GS_AUTOMATION_OK", res.stdout)


class TestFinanzasHTTPServer(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.orig_data_dir = server.DATA_DIR
        self.orig_state_file = server.STATE_FILE
        server.DATA_DIR = self.temp_dir.name
        server.STATE_FILE = os.path.join(self.temp_dir.name, "family_state.json")

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.FinanzasHandler)
        self.port = self.httpd.server_address[1]
        self.base_url = f"http://127.0.0.1:{self.port}"
        self.server_thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.server_thread.start()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        server.DATA_DIR = self.orig_data_dir
        server.STATE_FILE = self.orig_state_file
        self.temp_dir.cleanup()

    def _get_json(self, path):
        with urlopen(f"{self.base_url}{path}", timeout=5) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))

    def _post_raw(self, path, raw_bytes):
        req = Request(
            f"{self.base_url}{path}",
            data=raw_bytes,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urlopen(req, timeout=5) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except HTTPError as err:
            return err.code, json.loads(err.read().decode("utf-8"))

    def test_endpoints_info_health_state_and_error_handling(self):
        # 1. GET /api/info
        status, info = self._get_json("/api/info")
        self.assertEqual(status, 200)
        self.assertEqual(info["status"], "ok")
        self.assertIn("localIp", info)

        # 2. GET /api/health cuando aún no hay archivo de estado
        status, health = self._get_json("/api/health")
        self.assertEqual(status, 200)
        self.assertEqual(health["status"], "ok")
        self.assertEqual(health["version"], 3)
        self.assertEqual(health["transactionCount"], 0)

        # 3. GET /api/state inicial -> empty
        status, st = self._get_json("/api/state")
        self.assertEqual(status, 200)
        self.assertEqual(st["status"], "empty")

        # 4. POST /api/state desde iPhone de Mauricio
        payload_el = {
            "payload": {
                "version": 3,
                "demoCleared": True,
                "lastUpdated": "2026-11-02T12:00:00Z",
                "transactions": [
                    {
                        "id": "tx_el_1",
                        "date": "2026-11-02",
                        "type": "expense",
                        "amount": 20000,
                        "author": "el",
                        "createdAt": "2026-11-02T12:00:00Z",
                    }
                ],
            }
        }
        status, post_res_1 = self._post_raw("/api/state", json.dumps(payload_el).encode("utf-8"))
        self.assertEqual(status, 200)
        self.assertEqual(post_res_1["status"], "ok")
        self.assertEqual(len(post_res_1["payload"]["transactions"]), 1)

        # 5. POST /api/state concurrente desde iPhone de Marie
        payload_ella = {
            "payload": {
                "version": 3,
                "demoCleared": True,
                "lastUpdated": "2026-11-02T12:02:00Z",
                "transactions": [
                    {
                        "id": "tx_ella_1",
                        "date": "2026-11-02",
                        "type": "expense",
                        "amount": 15000,
                        "author": "ella",
                        "createdAt": "2026-11-02T12:02:00Z",
                    }
                ],
            }
        }
        status, post_res_2 = self._post_raw("/api/state", json.dumps(payload_ella).encode("utf-8"))
        self.assertEqual(status, 200)
        self.assertEqual(len(post_res_2["payload"]["transactions"]), 2)

        # 6. GET /api/health y GET /api/state reflejan las 2 transacciones fusionadas
        status, health_after = self._get_json("/api/health")
        self.assertEqual(status, 200)
        self.assertEqual(health_after["transactionCount"], 2)

        status, state_after = self._get_json("/api/state")
        self.assertEqual(status, 200)
        self.assertEqual(state_after["status"], "ok")
        self.assertEqual(len(state_after["payload"]["transactions"]), 2)

        # 7. Manejo de errores JSON a prueba de balas
        status_bad, bad_res = self._post_raw("/api/state", b"{invalid_json:")
        self.assertEqual(status_bad, 400)
        self.assertEqual(bad_res["status"], "error")

        status_empty, empty_res = self._post_raw("/api/state", b"   ")
        self.assertEqual(status_empty, 400)
        self.assertEqual(empty_res["status"], "error")

        status_list, list_res = self._post_raw("/api/state", b"[1, 2, 3]")
        self.assertEqual(status_list, 400)
        self.assertEqual(list_res["status"], "error")

    def test_security_path_allowlist_cors_and_pin_protection(self):
        """Verifica bloqueo de rutas privadas (/data, /.git, /server.py), filtro Origin y autenticación X-Family-Pin."""
        # 1. Bloqueo de rutas sensibles en servidor estático
        for forbidden_path in ("/data/family_state.json", "/.git/config", "/server.py", "/tests/test_crdt_sync.py"):
            req = Request(f"{self.base_url}{forbidden_path}", method="GET")
            try:
                with urlopen(req, timeout=5) as resp:
                    self.fail(f"Se esperaba 403 para {forbidden_path}, pero respondió {resp.status}")
            except HTTPError as err:
                self.assertEqual(err.code, 403)

        # 2. Permitir plantilla pública Code.gs para el botón de copiar código
        with urlopen(f"{self.base_url}/google-sheets-sync/Code.gs", timeout=5) as resp:
            self.assertEqual(resp.status, 200)

        # 3. Bloqueo de Origin externo no autorizado (CSRF/CORS)
        evil_req = Request(
            f"{self.base_url}/api/state",
            headers={"Origin": "https://evil-attacker.example.com"},
            method="GET",
        )
        try:
            with urlopen(evil_req, timeout=5) as resp:
                self.fail(f"Se esperaba 403 para Origin malicioso, pero respondió {resp.status}")
        except HTTPError as err:
            self.assertEqual(err.code, 403)

        # 4. Protección por PIN Familiar (syncPin)
        pin_payload = {
            "payload": {
                "version": 3,
                "demoCleared": True,
                "sharedIntegrations": {
                    "syncPin": "2468",
                    "updatedAt": "2026-11-14T22:00:00.000Z",
                },
                "transactions": [],
            }
        }
        status_init, _ = self._post_raw("/api/state", json.dumps(pin_payload).encode("utf-8"))
        self.assertEqual(status_init, 200)

        # Sin PIN -> 403
        try:
            with urlopen(f"{self.base_url}/api/state", timeout=5) as resp:
                self.fail(f"Se esperaba 403 sin X-Family-Pin, pero respondió {resp.status}")
        except HTTPError as err:
            self.assertEqual(err.code, 403)

        # Con PIN incorrecto -> 403
        wrong_pin_req = Request(
            f"{self.base_url}/api/state",
            headers={"X-Family-Pin": "9999"},
            method="GET",
        )
        try:
            with urlopen(wrong_pin_req, timeout=5) as resp:
                self.fail(f"Se esperaba 403 con PIN incorrecto, pero respondió {resp.status}")
        except HTTPError as err:
            self.assertEqual(err.code, 403)

        # Con PIN correcto -> 200
        ok_pin_req = Request(
            f"{self.base_url}/api/state",
            headers={"X-Family-Pin": "2468"},
            method="GET",
        )
        with urlopen(ok_pin_req, timeout=5) as resp:
            self.assertEqual(resp.status, 200)
            body = json.loads(resp.read().decode("utf-8"))
            self.assertEqual(body["status"], "ok")

    def test_pwa_desktop_and_iphone_readiness(self):
        """Verifica manifest.json, íconos PNG reales (180/192/512), SheetJS offline, sw.js y rutas estáticas PWA."""
        import re
        import struct

        root_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

        def read_png_dimensions(filepath):
            with open(filepath, "rb") as pf:
                sig = pf.read(8)
                self.assertEqual(sig, b"\x89PNG\r\n\x1a\n", f"Firma PNG inválida en {filepath}")
                _len, chunk_type = struct.unpack(">I4s", pf.read(8))
                self.assertEqual(chunk_type, b"IHDR", f"Chunk IHDR faltante en {filepath}")
                w, h = struct.unpack(">II", pf.read(8))
                return w, h

        # 1. Validar manifest.json
        manifest_path = os.path.join(root_dir, "manifest.json")
        with open(manifest_path, "r", encoding="utf-8") as mf:
            manifest = json.load(mf)

        self.assertEqual(manifest.get("display"), "standalone")
        self.assertTrue(manifest.get("id"))
        self.assertTrue(manifest.get("start_url"))
        self.assertTrue(manifest.get("scope"))
        self.assertGreaterEqual(len(manifest.get("shortcuts", [])), 2)

        icons = manifest.get("icons", [])
        png_sizes_seen = set()
        has_maskable = False
        for icon in icons:
            rel = icon["src"].lstrip("./")
            full_icon = os.path.join(root_dir, rel)
            self.assertTrue(os.path.isfile(full_icon), f"Ícono faltante en disco: {rel}")
            if icon.get("type") == "image/png":
                w, h = read_png_dimensions(full_icon)
                expected = f"{w}x{h}"
                self.assertEqual(icon.get("sizes"), expected, f"Tamaño PNG no coincide para {rel}")
                png_sizes_seen.add((w, h))
                if "maskable" in str(icon.get("purpose", "")):
                    has_maskable = True

        self.assertIn((192, 192), png_sizes_seen)
        self.assertIn((512, 512), png_sizes_seen)
        self.assertTrue(has_maskable, "Se requiere un ícono maskable 512x512 para escritorio/móvil")

        # 2. Validar apple-touch-icon 180x180, favicon 32x32 y SheetJS local
        apple_icon = os.path.join(root_dir, "assets", "icons", "apple-touch-icon-180.png")
        self.assertEqual(read_png_dimensions(apple_icon), (180, 180))
        favicon_32 = os.path.join(root_dir, "assets", "icons", "icon-32.png")
        self.assertEqual(read_png_dimensions(favicon_32), (32, 32))

        xlsx_local = os.path.join(root_dir, "vendor", "xlsx-0.20.3.full.min.js")
        self.assertTrue(os.path.isfile(xlsx_local))
        self.assertGreater(os.path.getsize(xlsx_local), 100_000)

        # 3. Validar index.html y sw.js (todos los ASSETS precacheados existen en disco)
        with open(os.path.join(root_dir, "index.html"), "r", encoding="utf-8") as hf:
            index_html = hf.read()
        self.assertIn('rel="apple-touch-icon"', index_html)
        self.assertIn("./assets/icons/apple-touch-icon-180.png", index_html)
        self.assertIn("./vendor/xlsx-0.20.3.full.min.js", index_html)
        self.assertIn('name="mobile-web-app-capable" content="yes"', index_html)

        with open(os.path.join(root_dir, "sw.js"), "r", encoding="utf-8") as sf:
            sw_js = sf.read()
        assets_match = re.search(r"const ASSETS\s*=\s*\[(.*?)\];", sw_js, re.S)
        self.assertIsNotNone(assets_match, "No se encontró const ASSETS en sw.js")
        asset_paths = re.findall(r"'([^']+)'", assets_match.group(1))
        self.assertIn("./vendor/xlsx-0.20.3.full.min.js", asset_paths)
        self.assertIn("./assets/icons/icon-192.png", asset_paths)
        self.assertIn("./assets/icons/apple-touch-icon-180.png", asset_paths)
        for asset in asset_paths:
            if asset == "./":
                continue
            rel_asset = asset.lstrip("./")
            self.assertTrue(
                os.path.isfile(os.path.join(root_dir, rel_asset)),
                f"Asset precacheado en sw.js no existe en disco: {asset}",
            )

        # 4. Verificar que server.py entrega todos los assets PWA con HTTP 200
        for public_path in (
            "/manifest.json",
            "/sw.js",
            "/assets/icons/icon.svg",
            "/assets/icons/icon-32.png",
            "/assets/icons/icon-192.png",
            "/assets/icons/icon-512.png",
            "/assets/icons/icon-maskable-512.png",
            "/assets/icons/apple-touch-icon-180.png",
            "/vendor/xlsx-0.20.3.full.min.js",
        ):
            with urlopen(f"{self.base_url}{public_path}", timeout=5) as resp:
                self.assertEqual(resp.status, 200, f"Ruta PWA falló en server.py: {public_path}")
                self.assertGreater(len(resp.read()), 0)


if __name__ == "__main__":
    unittest.main()
