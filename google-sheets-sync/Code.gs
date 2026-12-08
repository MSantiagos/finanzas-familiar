/**
 * FINANZAS FAMILIAR — MOTOR DE SINCRONIZACIÓN EN GOOGLE SHEETS (CON FUSIÓN CRDT-LITE)
 *
 * INSTRUCCIONES (90 segundos):
 * 1. Abre https://sheets.new en tu cuenta de Google y ponle de nombre "Finanzas Familiar".
 * 2. En el menú superior, haz clic en "Extensiones" -> "Apps Script".
 * 3. Borra el código que aparece por defecto y pega TODO este archivo.
 * 4. Haz clic en el botón azul "Implementar" (arriba a la derecha) -> "Nueva implementación".
 * 5. En "Selecciona el tipo" (ícono de engranaje), elige "Aplicación web".
 * 6. En "Ejecutar como": elige "Yo".
 * 7. En "Quién tiene acceso": elige "Cualquier persona" (esto permite que el iPhone tuyo en Santiago y el de Marie en Algarrobo sincronicen sin bloqueo de sesión).
 * 8. Haz clic en "Implementar", autoriza los permisos y COPIA la "URL de la aplicación web".
 * 9. Pega esa URL en la pestaña "☁️ App & IA" de tu App Finanzas Familiar y envíale el Link Mágico por WhatsApp a Marie.
 * 10. (OPCIONAL — AUTOMATIZACIÓN GMAIL 0 TOKENS): En el selector de funciones arriba junto a "▷ Ejecutar",
 *     elige "instalarAutomatizacionDiariaGmail" y presiona "▷ Ejecutar" UNA sola vez para que lea tus correos
 *     bancarios automáticamente cada 1 hora sin gastar tokens y con tu Mac apagado.
 */

var DEFAULT_FIXED_ORDER_ = [
  'fix_arriendo',
  'fix_gGCC',
  'fix_luz',
  'fix_agua',
  'fix_gas',
  'fix_internet',
  'fix_suscripciones'
];

var DEFAULT_CATEGORIES_CATALOG_ = [
  { id: 'supermercado', name: 'Supermercado y Feria', icon: '🛒', color: '#10b981', group: 'esencial', defaultBudget: 450000 },
  { id: 'hija', name: 'Hija (Pañales, Leche, Ropa)', icon: '👶', color: '#ec4899', group: 'esencial', defaultBudget: 155000 },
  { id: 'vivienda_fijos', name: 'Vivienda y Cuentas Fijas', icon: '🏠', color: '#3b82f6', group: 'fijo', defaultBudget: 850000 },
  { id: 'salud_farmacia', name: 'Salud y Farmacia', icon: '💊', color: '#06b6d4', group: 'esencial', defaultBudget: 85000 },
  { id: 'transporte', name: 'Transporte, Auto y Bencina', icon: '🚗', color: '#f59e0b', group: 'esencial', defaultBudget: 140000 },
  { id: 'delivery_salidas', name: 'Delivery, Salidas y Cafés', icon: '🍔', color: '#ef4444', group: 'estilo_vida', defaultBudget: 105000 },
  { id: 'hogar_varios', name: 'Hogar, Aseo y Varios', icon: '🧹', color: '#8b5cf6', group: 'esencial', defaultBudget: 70000 },
  { id: 'gatos_mascotas', name: 'Gatos (Comida, Arena y Vet)', icon: '🐱', color: '#a855f7', group: 'esencial', defaultBudget: 65000 },
  { id: 'suscripciones', name: 'Suscripciones y Apps', icon: '📺', color: '#6366f1', group: 'fijo', defaultBudget: 35000 },
  { id: 'suscripciones_anuales', name: 'Suscripciones Anuales (Renovación del Mes)', icon: '📅', color: '#0ea5e9', group: 'fijo', defaultBudget: 0, isDynamicAnnual: true },
  { id: 'gustos_personales', name: 'Gustos y Compras Personales', icon: '🎁', color: '#f97316', group: 'estilo_vida', defaultBudget: 85000 },
  { id: 'imprevistos', name: 'Imprevistos y Otros', icon: '🚨', color: '#64748b', group: 'esencial', defaultBudget: 60000 }
];

var PAYMENT_LABELS_ = {
  bch_ctacte: 'Banco de Chile (Cta. Corriente)',
  bch_vista: 'Banco de Chile (Cta. Vista)',
  cmr_falabella: 'CMR Falabella (Crédito)',
  cuenta_mujer: 'Cuenta Mi Mujer (Fondos transferidos)',
  efectivo: 'Efectivo'
};

var DB_CHUNK_SIZE_ = 40000;

function cmpStr_(a, b) {
  var sa = String(a || '');
  var sb = String(b || '');
  return sa < sb ? -1 : (sa > sb ? 1 : 0);
}

function normIso_(val) {
  var raw = String(val || '').trim();
  if (!raw) return '';
  var ms = Date.parse(raw);
  if (!isNaN(ms)) {
    return new Date(ms).toISOString();
  }
  return raw;
}

function sanitizeCell_(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'number' || typeof val === 'boolean') return val;
  var str = String(val);
  if (/^[\s]*[=+\-@]|^[\t\r]/.test(str)) {
    return "'" + str;
  }
  return str;
}

function readDbStateFromSheet_(dbSheet) {
  var lastRow = Math.max(2, dbSheet.getLastRow());
  var rows = dbSheet.getRange(2, 1, lastRow - 1, 2).getValues();
  var chunks = [];
  var updatedAt = '';
  for (var i = 0; i < rows.length; i++) {
    var cellA = rows[i][0];
    if (i === 0) {
      updatedAt = rows[i][1] || '';
    }
    if (cellA !== null && cellA !== undefined && String(cellA) !== '') {
      chunks.push(String(cellA));
    }
  }
  var fullJson = chunks.join('');
  if (!fullJson) {
    return { state: null, updatedAt: '' };
  }
  return {
    state: JSON.parse(fullJson),
    updatedAt: updatedAt
  };
}

function writeDbStateToSheet_(dbSheet, mergedState, nowStr) {
  var fullJson = JSON.stringify(mergedState);
  var chunks = [];
  for (var offset = 0; offset < fullJson.length; offset += DB_CHUNK_SIZE_) {
    chunks.push(fullJson.slice(offset, offset + DB_CHUNK_SIZE_));
  }
  if (chunks.length === 0) {
    chunks.push('{}');
  }
  var rows = chunks.map(function (chunk, idx) {
    return [chunk, idx === 0 ? nowStr : 'CHUNK_' + idx];
  });
  var prevLastRow = dbSheet.getLastRow();
  dbSheet.getRange('A1:B1').setValues([['JSON_STATE', 'LAST_UPDATED']]);
  dbSheet.getRange(2, 1, rows.length, 2).setValues(rows);
  if (prevLastRow > rows.length + 1) {
    dbSheet.getRange(rows.length + 2, 1, prevLastRow - (rows.length + 1), 2).clearContent();
  }
}

function isPinValid_(existingState, providedPin) {
  var storedPin = String(
    (existingState && existingState.sharedIntegrations && existingState.sharedIntegrations.syncPin) || ''
  ).trim();
  if (!storedPin) return true;
  return String(providedPin || '').trim() === storedPin;
}

function doGet(e) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var dbSheet = getOrCreateDbSheet_(ss);
    var dbData = readDbStateFromSheet_(dbSheet);

    if (!dbData.state) {
      return jsonResponse_({
        status: 'empty',
        message: 'Aún no hay datos guardados en la nube.'
      });
    }

    var reqPin = (e && e.parameter && e.parameter.pin) ? e.parameter.pin : '';
    if (!isPinValid_(dbData.state, reqPin)) {
      return jsonResponse_({
        status: 'error',
        message: 'PIN familiar inválido o requerido para sincronizar.'
      });
    }

    return jsonResponse_({
      status: 'ok',
      payload: dbData.state,
      updatedAt: dbData.updatedAt
    });
  } catch (err) {
    return jsonResponse_({
      status: 'error',
      message: String(err)
    });
  }
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    var rawContents = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    var body = JSON.parse(rawContents);
    var action = String((body && body.action) || (e && e.parameter && e.parameter.action) || 'SYNC_UP').trim().toUpperCase();

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var dbSheet = getOrCreateDbSheet_(ss);
    var existing = null;
    try {
      var dbData = readDbStateFromSheet_(dbSheet);
      existing = dbData.state;
    } catch (parseErr) {
      existing = null;
    }

    var incoming = body && body.payload ? body.payload : body;
    var providedPin =
      (body && body.syncPin) ||
      (incoming && incoming.sharedIntegrations && incoming.sharedIntegrations.syncPin) ||
      (e && e.parameter && e.parameter.pin) ||
      '';
    if (!isPinValid_(existing, providedPin)) {
      return jsonResponse_({
        status: 'error',
        message: 'PIN familiar inválido o requerido para guardar en Google Sheets.'
      });
    }

    var nowStr = new Date().toISOString();

    // 1. Endpoint instantáneo para Atajo de iPhone (Apple Pay / Wallet — 0 tokens)
    if (action === 'APPLE_PAY') {
      var apRes = processApplePayPayload_(existing, body, nowStr);
      if (apRes.status === 'error') {
        return jsonResponse_(apRes);
      }
      if (apRes.changed) {
        apRes.state.lastUpdated = nowStr;
        writeDbStateToSheet_(dbSheet, apRes.state, nowStr);
        updateReadableSheets_(ss, apRes.state);
      }
      return jsonResponse_({
        status: 'ok',
        added: apRes.added,
        matchedExisting: apRes.matchedExisting,
        transaction: apRes.transaction,
        syncedAt: nowStr
      });
    }

    // 2. Endpoint para disparar lectura manual de correos bancarios Gmail desde la App (0 tokens)
    if (action === 'SYNC_GMAIL') {
      var daysBack = Math.max(1, Math.min(30, Number((body && body.daysBack) || 7)));
      var gmRes = scanGmailIntoState_(existing, daysBack, nowStr);
      if (gmRes.changed) {
        gmRes.state.lastUpdated = nowStr;
        writeDbStateToSheet_(dbSheet, gmRes.state, nowStr);
        updateReadableSheets_(ss, gmRes.state);
      }
      return jsonResponse_({
        status: 'ok',
        importedCount: gmRes.importedCount,
        reconciledCount: gmRes.reconciledCount,
        scannedMessages: gmRes.scannedMessages,
        syncedAt: nowStr,
        payload: gmRes.state
      });
    }

    // 3. Flujo estándar SYNC_UP (CRDT-Lite completo)
    if (!incoming || typeof incoming !== 'object') {
      return jsonResponse_({ status: 'error', message: 'Sin payload' });
    }

    var merged = mergeFamilyStates_(existing, incoming);
    merged.lastUpdated = nowStr;

    writeDbStateToSheet_(dbSheet, merged, nowStr);
    updateReadableSheets_(ss, merged);

    return jsonResponse_({
      status: 'ok',
      syncedAt: nowStr,
      payload: merged
    });
  } catch (err) {
    return jsonResponse_({
      status: 'error',
      message: String(err)
    });
  } finally {
    try {
      lock.releaseLock();
    } catch (ignore) {}
  }
}

function mergeTwoTransactions_(prev, cand) {
  var prevStamp = normIso_(prev.updatedAt || prev.createdAt || '');
  var candStamp = normIso_(cand.updatedAt || cand.createdAt || '');
  var prevRec = Boolean(prev.reconciled);
  var candRec = Boolean(cand.reconciled);

  var winner;
  var loser;
  if (candStamp > prevStamp) {
    winner = cand;
    loser = prev;
  } else if (prevStamp > candStamp) {
    winner = prev;
    loser = cand;
  } else {
    if (prevRec && !candRec) {
      winner = prev;
      loser = cand;
    } else {
      winner = cand;
      loser = prev;
    }
  }

  var mergedTx = Object.assign({}, loser, winner);
  if (prevRec || candRec) {
    mergedTx.reconciled = true;
    var fp = winner.bankFingerprint || loser.bankFingerprint;
    if (fp) {
      mergedTx.bankFingerprint = fp;
    }
  }
  return mergedTx;
}

/**
 * Fusión CRDT LWW-Element-Set determinista, idempotente y conmutativa alineada 100% con server.py y storage.js.
 */
function mergeFamilyStates_(existing, incoming) {
  if (!existing || typeof existing !== 'object') return incoming;
  if (!incoming || typeof incoming !== 'object') return existing;

  // 1. Comparar timestamps de deletedTransactionIds conservando el más reciente
  var deleted = {};
  var existingDel = existing.deletedTransactionIds || {};
  var incomingDel = incoming.deletedTransactionIds || {};
  Object.keys(existingDel).forEach(function (txId) {
    deleted[txId] = existingDel[txId];
  });
  Object.keys(incomingDel).forEach(function (txId) {
    var prevTs = normIso_(deleted[txId] || '');
    var nextTs = normIso_(incomingDel[txId] || '');
    if (!prevTs || nextTs >= prevTs) {
      deleted[txId] = incomingDel[txId];
    }
  });

  // 2. Propagar demoCleared incluso si uno de los estados ya limpió las transacciones isDemo
  var existingTxs = Array.isArray(existing.transactions) ? existing.transactions : [];
  var incomingTxs = Array.isArray(incoming.transactions) ? incoming.transactions : [];
  var hasDemoExisting = existingTxs.some(function (t) { return Boolean(t && t.isDemo); });
  var hasDemoIncoming = incomingTxs.some(function (t) { return Boolean(t && t.isDemo); });

  var demoCleared =
    Boolean(existing.demoCleared) ||
    Boolean(incoming.demoCleared) ||
    (hasDemoExisting && Array.isArray(incoming.transactions) && !hasDemoIncoming) ||
    (hasDemoIncoming && Array.isArray(existing.transactions) && !hasDemoExisting);

  // 3. Fusionar transactions por ID respetando LWW contra tombstones y priorizando reconciled === true
  var txMap = {};
  var allTxs = existingTxs.concat(incomingTxs);
  for (var i = 0; i < allTxs.length; i++) {
    var tx = allTxs[i];
    if (!tx || !tx.id) continue;
    if (deleted[tx.id]) {
      var txStamp = normIso_(tx.updatedAt || tx.createdAt || '');
      var delStamp = normIso_(deleted[tx.id]);
      if (txStamp && delStamp && txStamp > delStamp) {
        delete deleted[tx.id];
      } else {
        continue;
      }
    }
    if (demoCleared && tx.isDemo) continue;

    var prev = txMap[tx.id];
    if (!prev) {
      txMap[tx.id] = Object.assign({}, tx);
    } else {
      txMap[tx.id] = mergeTwoTransactions_(prev, tx);
    }
  }

  var mergedTxs = Object.keys(txMap).map(function (k) { return txMap[k]; });
  mergedTxs.sort(function (a, b) {
    return (
      cmpStr_(b.date, a.date) ||
      cmpStr_(b.createdAt, a.createdAt) ||
      cmpStr_(b.id, a.id)
    );
  });

  // 4. Fusionar learnedContacts
  var learnedContacts = Object.assign({}, existing.learnedContacts || {});
  var incomingContacts = incoming.learnedContacts || {};
  Object.keys(incomingContacts).forEach(function (ck) {
    var prevC = learnedContacts[ck];
    var nextC = incomingContacts[ck];
    if (!prevC || typeof prevC !== 'object' || typeof nextC !== 'object') {
      learnedContacts[ck] = nextC;
    } else {
      var prevU = normIso_(prevC.updatedAt || '');
      var nextU = normIso_(nextC.updatedAt || '');
      if (nextU >= prevU) {
        learnedContacts[ck] = nextC;
      }
    }
  });

  // 5. Fusionar monthlyBudgets comparando updatedAt y lockedCategoriesUpdatedAt de cada mes (YYYY-MM)
  var monthlyBudgets = Object.assign({}, existing.monthlyBudgets || {});
  var incomingBudgets = incoming.monthlyBudgets || {};
  Object.keys(incomingBudgets).forEach(function (ym) {
    var cfgB = incomingBudgets[ym];
    if (!cfgB || typeof cfgB !== 'object') return;
    var cfgA = monthlyBudgets[ym];
    if (!cfgA || typeof cfgA !== 'object') {
      monthlyBudgets[ym] = cfgB;
    } else {
      var uA = normIso_(cfgA.updatedAt || '');
      var uB = normIso_(cfgB.updatedAt || '');
      var lockUA = normIso_(cfgA.lockedCategoriesUpdatedAt || cfgA.updatedAt || '');
      var lockUB = normIso_(cfgB.lockedCategoriesUpdatedAt || cfgB.updatedAt || '');
      var mergedLocks;
      var mergedLockU;
      if (lockUB > lockUA) {
        mergedLocks = Object.assign({}, cfgB.lockedCategories || {});
        mergedLockU = cfgB.lockedCategoriesUpdatedAt || cfgB.updatedAt || '';
      } else if (lockUA > lockUB) {
        mergedLocks = Object.assign({}, cfgA.lockedCategories || {});
        mergedLockU = cfgA.lockedCategoriesUpdatedAt || cfgA.updatedAt || '';
      } else {
        mergedLocks = Object.assign({}, cfgB.lockedCategories || {}, cfgA.lockedCategories || {});
        mergedLockU = cfgA.lockedCategoriesUpdatedAt || cfgB.lockedCategoriesUpdatedAt || cfgA.updatedAt || cfgB.updatedAt || '';
      }

      if (uB >= uA) {
        monthlyBudgets[ym] = Object.assign({}, cfgA, cfgB, {
          categories: Object.assign({}, cfgA.categories || {}, cfgB.categories || {}),
          lockedCategories: mergedLocks,
          lockedCategoriesUpdatedAt: mergedLockU
        });
      } else {
        monthlyBudgets[ym] = Object.assign({}, cfgB, cfgA, {
          categories: Object.assign({}, cfgB.categories || {}, cfgA.categories || {}),
          lockedCategories: mergedLocks,
          lockedCategoriesUpdatedAt: mergedLockU
        });
      }
    }
  });

  // Normalizar catálogo de categorías alineado con storage.js y server.py
  var catsById = {};
  DEFAULT_CATEGORIES_CATALOG_.forEach(function (c) {
    catsById[c.id] = Object.assign({}, c);
  });
  [existing.categories || [], incoming.categories || []].forEach(function (cList) {
    if (Array.isArray(cList)) {
      cList.forEach(function (cItem) {
        if (cItem && cItem.id) {
          catsById[cItem.id] = Object.assign({}, catsById[cItem.id] || {}, cItem);
        }
      });
    }
  });
  var canonicalIds = DEFAULT_CATEGORIES_CATALOG_.map(function (c) { return c.id; });
  var mergedCategories = Object.keys(catsById).map(function (id) { return catsById[id]; }).sort(function (a, b) {
    var idxA = canonicalIds.indexOf(a.id);
    var idxB = canonicalIds.indexOf(b.id);
    if (idxA !== -1 && idxB !== -1) return idxA - idxB;
    if (idxA !== -1) return -1;
    if (idxB !== -1) return 1;
    return cmpStr_(a.id, b.id);
  });

  // 6. Fusionar fixedTemplates por id respetando deletedFixedTemplateIds (LWW)
  var deletedFixed = {};
  var existingDelFix = existing.deletedFixedTemplateIds || {};
  var incomingDelFix = incoming.deletedFixedTemplateIds || {};
  Object.keys(existingDelFix).forEach(function (fId) {
    deletedFixed[fId] = existingDelFix[fId];
  });
  Object.keys(incomingDelFix).forEach(function (fId) {
    var prevTs = normIso_(deletedFixed[fId] || '');
    var nextTs = normIso_(incomingDelFix[fId] || '');
    if (!prevTs || nextTs >= prevTs) {
      deletedFixed[fId] = incomingDelFix[fId];
    }
  });

  var tplMap = {};
  var allTpls = (existing.fixedTemplates || []).concat(incoming.fixedTemplates || []);
  for (var j = 0; j < allTpls.length; j++) {
    var tpl = allTpls[j];
    if (!tpl || !tpl.id) continue;
    if (deletedFixed[tpl.id]) {
      var tplStamp = normIso_(tpl.updatedAt || tpl.createdAt || '');
      var delFixStamp = normIso_(deletedFixed[tpl.id]);
      if (tplStamp && delFixStamp && tplStamp > delFixStamp) {
        delete deletedFixed[tpl.id];
      } else {
        continue;
      }
    }
    var normTpl =
      tpl.id === 'fix_suscripciones' && tpl.categoryId === 'gustos_personales'
        ? Object.assign({}, tpl, { categoryId: 'suscripciones' })
        : tpl;
    var prevTpl = tplMap[normTpl.id];
    if (!prevTpl) {
      tplMap[normTpl.id] = normTpl;
    } else {
      var tplUA = normIso_(prevTpl.updatedAt || '');
      var tplUB = normIso_(normTpl.updatedAt || '');
      if (tplUB >= tplUA) {
        tplMap[normTpl.id] = normTpl;
      }
    }
  }
  var mergedTemplates = Object.keys(tplMap).map(function (id) { return tplMap[id]; });
  mergedTemplates.sort(function (a, b) {
    var idxA = DEFAULT_FIXED_ORDER_.indexOf(a.id);
    var idxB = DEFAULT_FIXED_ORDER_.indexOf(b.id);
    if (idxA !== -1 && idxB !== -1) return idxA - idxB;
    if (idxA !== -1) return -1;
    if (idxB !== -1) return 1;
    return cmpStr_(a.id, b.id);
  });

  // 6b. Fusionar Bóveda de Patrimonio Intocable (patrimonyItems + deletedPatrimonyIds)
  var deletedPatrimony = {};
  var existingDelPat = existing.deletedPatrimonyIds || {};
  var incomingDelPat = incoming.deletedPatrimonyIds || {};
  Object.keys(existingDelPat).forEach(function (pId) {
    deletedPatrimony[pId] = existingDelPat[pId];
  });
  Object.keys(incomingDelPat).forEach(function (pId) {
    var prevTs = normIso_(deletedPatrimony[pId] || '');
    var nextTs = normIso_(incomingDelPat[pId] || '');
    if (!prevTs || nextTs >= prevTs) {
      deletedPatrimony[pId] = incomingDelPat[pId];
    }
  });

  var patMap = {};
  var allPat = (existing.patrimonyItems || []).concat(incoming.patrimonyItems || []);
  for (var pIdx = 0; pIdx < allPat.length; pIdx++) {
    var pat = allPat[pIdx];
    if (!pat || !pat.id) continue;
    if (deletedPatrimony[pat.id]) {
      var patStamp = normIso_(pat.updatedAt || pat.createdAt || '');
      var delPatStamp = normIso_(deletedPatrimony[pat.id]);
      if (patStamp && delPatStamp && patStamp > delPatStamp) {
        delete deletedPatrimony[pat.id];
      } else {
        continue;
      }
    }
    var prevPat = patMap[pat.id];
    if (!prevPat) {
      patMap[pat.id] = Object.assign({}, pat);
    } else {
      var patUA = normIso_(prevPat.updatedAt || prevPat.createdAt || '');
      var patUB = normIso_(pat.updatedAt || pat.createdAt || '');
      if (patUB >= patUA) {
        patMap[pat.id] = Object.assign({}, prevPat, pat);
      }
    }
  }
  var mergedPatrimony = Object.keys(patMap).map(function (id) { return patMap[id]; });
  mergedPatrimony.sort(function (a, b) {
    var amtB = Number(b.amountCLP !== undefined ? b.amountCLP : (b.amount || 0));
    var amtA = Number(a.amountCLP !== undefined ? a.amountCLP : (a.amount || 0));
    var diffAmt = amtB - amtA;
    if (diffAmt !== 0) return diffAmt;
    return cmpStr_(a.id, b.id);
  });

  // 6c. Fusionar familyConfig por updatedAt
  var mergedFamilyConfig = incoming.familyConfig || existing.familyConfig;
  if (existing.familyConfig && incoming.familyConfig) {
    var fcUA = normIso_(existing.familyConfig.updatedAt || '');
    var fcUB = normIso_(incoming.familyConfig.updatedAt || '');
    if (fcUA && fcUB) {
      mergedFamilyConfig = fcUB >= fcUA ? incoming.familyConfig : existing.familyConfig;
    } else if (fcUA && !fcUB) {
      mergedFamilyConfig = existing.familyConfig;
    } else {
      mergedFamilyConfig = incoming.familyConfig;
    }
  }

  // 6d. Fusionar Suscripciones Anuales Dinámicas (annualSubscriptions + deletedAnnualSubscriptionIds)
  var deletedAnnual = {};
  var existingDelAnn = existing.deletedAnnualSubscriptionIds || {};
  var incomingDelAnn = incoming.deletedAnnualSubscriptionIds || {};
  Object.keys(existingDelAnn).forEach(function (sId) {
    deletedAnnual[sId] = existingDelAnn[sId];
  });
  Object.keys(incomingDelAnn).forEach(function (sId) {
    var prevTs = normIso_(deletedAnnual[sId] || '');
    var nextTs = normIso_(incomingDelAnn[sId] || '');
    if (!prevTs || nextTs >= prevTs) {
      deletedAnnual[sId] = incomingDelAnn[sId];
    }
  });

  var annMap = {};
  var allAnn = (existing.annualSubscriptions || []).concat(incoming.annualSubscriptions || []);
  for (var aIdx = 0; aIdx < allAnn.length; aIdx++) {
    var ann = allAnn[aIdx];
    if (!ann || !ann.id) continue;
    if (deletedAnnual[ann.id]) {
      var annStamp = normIso_(ann.updatedAt || ann.createdAt || '');
      var delAnnStamp = normIso_(deletedAnnual[ann.id]);
      if (annStamp && delAnnStamp && annStamp > delAnnStamp) {
        delete deletedAnnual[ann.id];
      } else {
        continue;
      }
    }
    var prevAnn = annMap[ann.id];
    if (!prevAnn) {
      annMap[ann.id] = Object.assign({}, ann);
    } else {
      var annUA = normIso_(prevAnn.updatedAt || prevAnn.createdAt || '');
      var annUB = normIso_(ann.updatedAt || ann.createdAt || '');
      if (annUB >= annUA) {
        annMap[ann.id] = Object.assign({}, prevAnn, ann);
      }
    }
  }
  var mergedAnnualSubscriptions = Object.keys(annMap).map(function (id) { return annMap[id]; });
  mergedAnnualSubscriptions.sort(function (a, b) {
    var diffM = Number(a.billingMonth || 1) - Number(b.billingMonth || 1);
    if (diffM !== 0) return diffM;
    var diffName = cmpStr_(a.name, b.name);
    if (diffName !== 0) return diffName;
    return cmpStr_(a.id, b.id);
  });

  // 7. Fusionar sharedIntegrations con soporte LWW por updatedAt
  var sharedIntegrations = {
    googleSheetsWebhookUrl: '',
    geminiApiKey: ''
  };
  var existingShared = existing.sharedIntegrations || {};
  var incomingShared = incoming.sharedIntegrations || {};
  var siUA = normIso_(existingShared.updatedAt || '');
  var siUB = normIso_(incomingShared.updatedAt || '');
  if (siUA && siUB) {
    var firstSi = siUB >= siUA ? existingShared : incomingShared;
    var secondSi = siUB >= siUA ? incomingShared : existingShared;
    Object.assign(sharedIntegrations, firstSi, secondSi);
  } else {
    [existingShared, incomingShared].forEach(function (src) {
      Object.keys(src).forEach(function (k) {
        if (src[k] !== undefined && src[k] !== null && String(src[k]).trim() !== '') {
          sharedIntegrations[k] = src[k];
        } else if (!(k in sharedIntegrations)) {
          sharedIntegrations[k] = src[k];
        }
      });
    });
  }
  if (sharedIntegrations.googleSheetsUrl && !sharedIntegrations.googleSheetsWebhookUrl) {
    sharedIntegrations.googleSheetsWebhookUrl = sharedIntegrations.googleSheetsUrl;
  }
  if (sharedIntegrations.googleSheetsWebhookUrl && !sharedIntegrations.googleSheetsUrl) {
    sharedIntegrations.googleSheetsUrl = sharedIntegrations.googleSheetsWebhookUrl;
  }

  var existingLast = normIso_(existing.lastUpdated || '');
  var incomingLast = normIso_(incoming.lastUpdated || '');
  var latestStamp = incomingLast >= existingLast ? (incoming.lastUpdated || existing.lastUpdated) : existing.lastUpdated;

  var merged = Object.assign({}, existing, incoming);
  merged.version = 3;
  merged.familyConfig = mergedFamilyConfig;
  merged.categories = mergedCategories;
  merged.monthlyBudgets = monthlyBudgets;
  merged.fixedTemplates = mergedTemplates;
  merged.deletedFixedTemplateIds = deletedFixed;
  merged.annualSubscriptions = mergedAnnualSubscriptions;
  merged.deletedAnnualSubscriptionIds = deletedAnnual;
  merged.transactions = mergedTxs;
  merged.deletedTransactionIds = deleted;
  merged.patrimonyItems = mergedPatrimony;
  merged.deletedPatrimonyIds = deletedPatrimony;
  merged.learnedContacts = learnedContacts;
  merged.sharedIntegrations = sharedIntegrations;
  merged.demoCleared = demoCleared;
  merged.lastUpdated = latestStamp || new Date().toISOString();
  return merged;
}

function getOrCreateDbSheet_(ss) {
  var sheet = ss.getSheetByName('_DB_Sync');
  if (!sheet) {
    sheet = ss.insertSheet('_DB_Sync');
    sheet.getRange('A1:B1').setValues([['JSON_STATE', 'LAST_UPDATED']]);
  }
  return sheet;
}

function getOrCreateSheet_(ss, name, index) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    if (typeof index === 'number') {
      sheet = ss.insertSheet(name, index);
    } else {
      sheet = ss.insertSheet(name);
    }
  }
  sheet.clearContents();
  return sheet;
}

function resolveTxYm_(tx) {
  if (!tx) return '';
  return String(tx.budgetMonth || tx.date || '').slice(0, 7);
}

function detectActiveYearMonth_(state) {
  var nowYm = new Date().toISOString().slice(0, 7);
  var nonInstallmentCandidates = [];
  var allCandidates = [];
  var txs = (state && state.transactions) || [];
  for (var i = 0; i < txs.length; i++) {
    var tx = txs[i];
    if (!tx) continue;
    var ym = resolveTxYm_(tx);
    if (/^\d{4}-\d{2}$/.test(ym)) {
      allCandidates.push(ym);
      var instNum = Number(tx.installmentNumber || tx.installmentCurrent || 1);
      if (!(instNum > 1 && ym > nowYm)) {
        nonInstallmentCandidates.push(ym);
      }
    }
  }
  var budgets = (state && state.monthlyBudgets) || {};
  Object.keys(budgets).forEach(function (ym) {
    if (/^\d{4}-\d{2}$/.test(ym)) {
      nonInstallmentCandidates.push(ym);
      allCandidates.push(ym);
    }
  });
  var pool = nonInstallmentCandidates.length > 0 ? nonInstallmentCandidates : allCandidates;
  if (pool.length === 0) {
    return nowYm;
  }
  pool.sort();
  return pool[pool.length - 1];
}

function extractContactName_(rawNote) {
  if (!rawNote) return 'General';
  var cleaned = String(rawNote)
    .replace(/^(pago:|traspaso a:|traspaso de:|tef a:|tef de:|transferencia a:|transferencia de:)\s*/i, '')
    .replace(/\(conciliado.*?\)/gi, '')
    .replace(/\(reembolso.*?\)/gi, '')
    .replace(/\(devolución.*?\)/gi, '')
    .replace(/\(préstamo.*?\)/gi, '')
    .replace(/\(por cobrar.*?\)/gi, '')
    .replace(/\(nuestra parte.*?\)/gi, '')
    .trim();

  var parts = cleaned.split(/\s*[—\-:]\s*/);
  if (parts[0] && parts[0].trim().length >= 2) {
    cleaned = parts[0].trim();
  }
  if (!cleaned) return 'General';
  return cleaned
    .toLowerCase()
    .split(/\s+/)
    .slice(0, 3)
    .map(function (w) { return w.charAt(0).toUpperCase() + w.slice(1); })
    .join(' ');
}

function formatInstallmentBadge_(tx) {
  var total = Math.round(Number((tx && (tx.installmentsTotal || tx.installments)) || 1));
  if (!(total > 1)) return '';
  var current = Math.max(
    1,
    Math.min(total, Math.round(Number((tx && (tx.installmentNumber || tx.installmentCurrent)) || 1)))
  );
  return 'Cuota ' + current + '/' + total;
}

function updateReadableSheets_(ss, state) {
  var activeYm = detectActiveYearMonth_(state);
  var categories = (state && state.categories) || [];
  var allTxs = ((state && state.transactions) || []).slice().sort(function (a, b) {
    var byDate = cmpStr_(b.date, a.date);
    if (byDate !== 0) return byDate;
    return cmpStr_(b.createdAt, a.createdAt);
  });
  var monthTxs = allTxs.filter(function (t) {
    return resolveTxYm_(t) === activeYm;
  });

  var husbandName = (state.familyConfig && state.familyConfig.husbandName) || 'Mauricio';
  var wifeName = (state.familyConfig && state.familyConfig.wifeName) || 'Marie';

  var catMap = {};
  categories.forEach(function (c) {
    catMap[c.id] = (c.icon ? c.icon + ' ' : '') + c.name;
  });

  // =========================================================================
  // 1. Hoja Movimientos
  // =========================================================================
  var movSheet = getOrCreateSheet_(ss, 'Movimientos', 0);
  var movHeaders = [['Fecha', 'Tipo', 'Categoría', 'Detalle / Nota', 'Monto (CLP)', 'Medio de Pago', 'Registrado Por', 'Conciliado']];
  movSheet.getRange(1, 1, 1, 8).setValues(movHeaders).setFontWeight('bold').setBackground('#0f172a').setFontColor('#ffffff');

  if (allTxs.length > 0) {
    var movRows = allTxs.map(function (t) {
      var baseTipo =
        t.type === 'expense' ? 'Gasto' :
        t.type === 'income' ? 'Ingreso' :
        t.type === 'reimbursement' ? 'Reembolso' :
        t.type === 'transfer_wife' ? 'Aporte a Fondo Familiar de ' + wifeName :
        t.type === 'cmr_payment' ? 'Pago CMR' :
        t.type === 'loan_received' ? 'Préstamo Recibido' :
        t.type === 'loan_repaid' ? 'Devolución Préstamo' :
        t.type === 'loan_given' ? 'Préstamo por Cobrar' :
        t.type === 'loan_collected' ? 'Préstamo Cobrado' :
        t.type === 'savings_withdrawal' ? 'Retiro de Ahorro' : 'Otro';
      var instBadge = formatInstallmentBadge_(t);
      var tipo = instBadge ? (baseTipo + ' (' + instBadge + ')') : baseTipo;
      var rawNote = String(t.note || '');
      var noteText = (instBadge && rawNote.toLowerCase().indexOf(instBadge.toLowerCase()) === -1)
        ? (rawNote ? (rawNote + ' (' + instBadge + ')') : instBadge)
        : rawNote;
      var cat = catMap[t.categoryId] || t.categoryId || '-';
      var autor = t.author === 'ella' ? wifeName : husbandName;
      var pmLabel = PAYMENT_LABELS_[t.paymentMethod] || t.paymentMethod || '';
      return [
        sanitizeCell_(t.date || ''),
        sanitizeCell_(tipo),
        sanitizeCell_(cat),
        sanitizeCell_(noteText),
        Number(t.amount || 0),
        sanitizeCell_(pmLabel),
        sanitizeCell_(autor),
        t.reconciled ? 'Verificado' : 'Pendiente'
      ];
    });
    movSheet.getRange(2, 1, movRows.length, 8).setValues(movRows);
  }

  // =========================================================================
  // Cálculos ejecutivos para Resumen_Mensual, Escudo_CMR_y_Mujer y Prestamos_y_Fijos
  // =========================================================================
  var monthCfg = (state.monthlyBudgets && state.monthlyBudgets[activeYm]) || {};
  var incomeTarget = Number(monthCfg.incomeTarget || (state.familyConfig && state.familyConfig.monthlyIncomeTarget) || 2350000);
  var baseSavingsGoal = Number(monthCfg.savingsGoal || (state.familyConfig && state.familyConfig.monthlySavingsGoal) || 250000);

  var realIncome = 0;
  var baseRealIncome = 0;
  var hasBaseIncomeParts = false;
  var extraIncomeTotal = 0;
  var extraIncomeToSavings = 0;
  var totalGrossExpense = 0;
  var totalReimbursed = 0;
  var cmrGrossMonth = 0;
  var cmrReimbMonth = 0;
  var cmrPaidMonth = 0;
  var wifeTransferredMonth = 0;
  var wifeGrossMonth = 0;
  var wifeReimbMonth = 0;

  var grossByCat = {};
  var reimbByCat = {};
  var spentByCat = {};
  categories.forEach(function (c) {
    grossByCat[c.id] = 0;
    reimbByCat[c.id] = 0;
    spentByCat[c.id] = 0;
  });

  monthTxs.forEach(function (tx) {
    var amt = Math.max(0, Math.round(Number(tx.amount || 0)));
    if (tx.type === 'income' || tx.type === 'base_income') {
      realIncome += amt;
      if (tx.type !== 'base_income' && (tx.isExtraIncome || tx.extraIncomeMode)) {
        extraIncomeTotal += amt;
        var mode = tx.extraIncomeMode || 'savings';
        var hasPct = typeof tx.extraBudgetPct === 'number' && !isNaN(tx.extraBudgetPct);
        var bPct = hasPct ? Math.max(0, Math.min(100, Math.round(Number(tx.extraBudgetPct)))) : (mode === 'savings' ? 0 : 100);
        var toBudget = (typeof tx.extraToBudgetAmount === 'number' && !isNaN(tx.extraToBudgetAmount))
          ? Math.max(0, Math.min(amt, Math.round(Number(tx.extraToBudgetAmount))))
          : Math.round((amt * bPct) / 100);
        extraIncomeToSavings += Math.max(0, amt - toBudget);
      } else {
        baseRealIncome += amt;
        if (tx.type === 'base_income' || tx.isBaseIncomePart || tx.categoryId === 'sueldo_base' || tx.categoryId === 'ingreso_sueldo') {
          hasBaseIncomeParts = true;
        }
      }
    } else if (tx.type === 'expense') {
      totalGrossExpense += amt;
      grossByCat[tx.categoryId] = (grossByCat[tx.categoryId] || 0) + amt;
      if (tx.paymentMethod === 'cmr_falabella') {
        cmrGrossMonth += amt;
      }
      if (tx.paymentMethod === 'cuenta_mujer') {
        wifeGrossMonth += amt;
      }
    } else if (tx.type === 'loan_given') {
      if (tx.paymentMethod === 'cmr_falabella') {
        cmrGrossMonth += amt;
      }
      if (tx.paymentMethod === 'cuenta_mujer') {
        wifeGrossMonth += amt;
      }
    } else if (tx.type === 'reimbursement') {
      totalReimbursed += amt;
      reimbByCat[tx.categoryId] = (reimbByCat[tx.categoryId] || 0) + amt;
      if (tx.paymentMethod === 'cmr_falabella') {
        cmrReimbMonth += amt;
      }
      if (tx.paymentMethod === 'cuenta_mujer') {
        wifeReimbMonth += amt;
      }
    } else if (tx.type === 'transfer_wife') {
      wifeTransferredMonth += amt;
    } else if (tx.type === 'cmr_payment') {
      cmrPaidMonth += amt;
    }
  });

  Object.keys(grossByCat).concat(Object.keys(reimbByCat)).forEach(function (cid) {
    spentByCat[cid] = Math.max(0, Number(grossByCat[cid] || 0) - Number(reimbByCat[cid] || 0));
  });

  var totalExpense = Math.max(0, totalGrossExpense - totalReimbursed);
  var cmrSpentMonth = Math.max(0, cmrGrossMonth - cmrReimbMonth);
  var wifeSpentMonth = Math.max(0, wifeGrossMonth - wifeReimbMonth);

  var cmrCumulativeGross = 0;
  var cmrCumulativeReimb = 0;
  var cmrCumulativePaid = 0;
  var wifeCumulativeTransferred = 0;
  var wifeCumulativeGross = 0;
  var wifeCumulativeReimb = 0;
  var loanLedger = {};

  allTxs.forEach(function (tx) {
    var amt = Math.max(0, Math.round(Number(tx.amount || 0)));
    var txYm = resolveTxYm_(tx);
    if (txYm && txYm <= activeYm) {
      if ((tx.type === 'expense' || tx.type === 'loan_given') && tx.paymentMethod === 'cmr_falabella') {
        cmrCumulativeGross += amt;
      } else if (tx.type === 'reimbursement' && tx.paymentMethod === 'cmr_falabella') {
        cmrCumulativeReimb += amt;
      } else if (tx.type === 'cmr_payment') {
        cmrCumulativePaid += amt;
      } else if (tx.type === 'transfer_wife') {
        wifeCumulativeTransferred += amt;
      } else if ((tx.type === 'expense' || tx.type === 'loan_given') && tx.paymentMethod === 'cuenta_mujer') {
        wifeCumulativeGross += amt;
      } else if (tx.type === 'reimbursement' && tx.paymentMethod === 'cuenta_mujer') {
        wifeCumulativeReimb += amt;
      }
    }

    if (
      tx.type === 'loan_received' ||
      tx.type === 'loan_repaid' ||
      tx.type === 'loan_given' ||
      tx.type === 'loan_collected' ||
      tx.type === 'loan_collection'
    ) {
      var contactName = extractContactName_(tx.note);
      var key = contactName.toLowerCase();
      if (!loanLedger[key]) {
        loanLedger[key] = {
          name: contactName,
          loan_received: 0,
          loan_repaid: 0,
          loan_given: 0,
          loan_collected: 0,
          lastDate: tx.date || ''
        };
      }
      var entry = loanLedger[key];
      if (String(tx.date || '') >= String(entry.lastDate || '')) {
        entry.lastDate = tx.date || '';
      }
      var normLoanType = tx.type === 'loan_collection' ? 'loan_collected' : tx.type;
      entry[normLoanType] = (entry[normLoanType] || 0) + amt;
    }
  });

  var cmrCumulativeSpent = Math.max(0, cmrCumulativeGross - cmrCumulativeReimb);
  var wifeCumulativeSpent = Math.max(0, wifeCumulativeGross - wifeCumulativeReimb);
  var baseEffectiveIncome = hasBaseIncomeParts
    ? Math.max(incomeTarget, baseRealIncome)
    : (baseRealIncome > 0 ? baseRealIncome : incomeTarget);
  var effectiveIncome = (extraIncomeTotal > 0 || hasBaseIncomeParts)
    ? (baseEffectiveIncome + extraIncomeTotal)
    : (realIncome > 0 ? realIncome : incomeTarget);
  var savingsGoal = baseSavingsGoal + extraIncomeToSavings;
  var availableReal = effectiveIncome - savingsGoal - totalExpense;

  // =========================================================================
  // 2. Hoja Resumen_Mensual
  // =========================================================================
  var resSheet = getOrCreateSheet_(ss, 'Resumen_Mensual');
  var resRows = [
    ['RESUMEN EJECUTIVO MENSUAL — FINANZAS FAMILIAR', activeYm, '', '', '', ''],
    ['Indicador Clave', 'Monto (CLP)', 'Meta / Referencia (CLP)', 'Diferencia / Estado', 'Detalle Ejecutivo', ''],
    ['Ingresos Reales vs Meta', realIncome, incomeTarget, effectiveIncome, realIncome > 0 ? 'Ingreso real registrado en el mes' : 'Usando meta mensual configurada', ''],
    ['Meta de Ahorro Intocable', savingsGoal, savingsGoal, 'PROTEGIDO', 'Se separa al inicio del mes antes de gastar', ''],
    ['Total Gastado en el Mes', totalExpense, effectiveIncome - savingsGoal, (effectiveIncome - savingsGoal) - totalExpense, 'Suma neta de gastos reales del mes', ''],
    ['Disponible Real del Mes', availableReal, effectiveIncome - savingsGoal, availableReal >= 0 ? 'SALUDABLE' : 'SOBREGIRO', 'Ingresos efectivos - Meta de ahorro - Total gastado', ''],
    ['', '', '', '', '', ''],
    ['Categoría', 'Presupuesto (CLP)', 'Gastado (CLP)', 'Disponible (CLP)', '% Usado', 'Estado']
  ];

  categories.forEach(function (cat) {
    var catBudgets = monthCfg.categories || {};
    var budget = Number(catBudgets[cat.id] !== undefined ? catBudgets[cat.id] : (cat.defaultBudget || 0));
    var spent = Number(spentByCat[cat.id] || 0);
    var avail = budget - spent;
    var pct = budget > 0 ? Math.round((spent / budget) * 100) : 0;
    var status = pct >= 95 ? 'ROJO' : (pct >= 75 ? 'AMARILLO' : 'VERDE');
    resRows.push([
      (cat.icon ? cat.icon + ' ' : '') + cat.name,
      budget,
      spent,
      avail,
      pct + '%',
      status
    ]);
  });

  resSheet.getRange(1, 1, resRows.length, 6).setValues(resRows);
  resSheet.getRange(1, 1, 1, 6).setFontWeight('bold').setBackground('#0f172a').setFontColor('#ffffff');
  resSheet.getRange(2, 1, 1, 6).setFontWeight('bold').setBackground('#1e293b').setFontColor('#ffffff');
  resSheet.getRange(8, 1, 1, 6).setFontWeight('bold').setBackground('#0f172a').setFontColor('#ffffff');

  // =========================================================================
  // 3. Hoja Escudo_CMR_y_Mujer
  // =========================================================================
  var escudoSheet = getOrCreateSheet_(ss, 'Escudo_CMR_y_Mujer');
  var cmrPendingReserve = Math.max(0, cmrCumulativeSpent - cmrCumulativePaid);
  var wifePendingBalance = wifeCumulativeTransferred - wifeCumulativeSpent;

  var cmrInstNotes = [];
  var cmrInstallmentRows = [];
  monthTxs.forEach(function (tx) {
    if (tx.type === 'expense' && tx.paymentMethod === 'cmr_falabella') {
      var badge = formatInstallmentBadge_(tx);
      if (badge) {
        var noteClean = sanitizeCell_(String(tx.note || 'Compra CMR').trim());
        cmrInstNotes.push(noteClean + ' (' + badge + ')');
        cmrInstallmentRows.push([
          '↳ Compra CMR en cuotas (' + sanitizeCell_(tx.date || activeYm) + '): ' + noteClean + ' — ' + badge,
          Number(tx.amount || 0),
          Number(tx.amount || 0),
          badge + ' activa en el mes e incluida en el Escudo CMR'
        ]);
      }
    }
  });

  var escudoRows = [
    ['PANEL EJECUTIVO — ESCUDO CMR FALABELLA Y FONDO FAMILIAR DE ' + wifeName.toUpperCase(), activeYm, '', ''],
    ['Sección / Indicador', 'Monto Mes Activo (CLP)', 'Acumulado con Arrastre (CLP)', 'Explicación Operativa'],
    ['ESCUDO CMR FALABELLA', '', '', 'Protección contra pago de tarjeta con ahorros'],
    [
      'Compras con CMR del mes',
      cmrSpentMonth,
      cmrCumulativeSpent,
      cmrInstNotes.length > 0
        ? 'Gastos pagados con tarjeta CMR Falabella — Incluye cuotas: ' + cmrInstNotes.join(', ')
        : 'Gastos pagados con tarjeta CMR Falabella'
    ],
    ['Pagos de facturación CMR registrados', cmrPaidMonth, cmrCumulativePaid, 'Abonos/pagos hechos desde Banco de Chile a CMR'],
    ['Reserva Intocable pendiente en Banco de Chile', Math.max(0, cmrSpentMonth - cmrPaidMonth), cmrPendingReserve, 'Dinero que DEBES mantener intacto en Banco de Chile para pagar CMR'],
    ['', '', '', ''],
    ['FONDO FAMILIAR EN CUENTA DE ' + wifeName.toUpperCase(), '', '', 'Gestión colaborativa en equipo sin duplicar gastos al transferir a ' + wifeName],
    ['Aportes transferidos al Fondo Familiar de ' + wifeName, wifeTransferredMonth, wifeCumulativeTransferred, 'Traspasos internos desde Banco de Chile al fondo familiar (no cuentan como gasto aún)'],
    ['Compras Familiares Registradas por ' + wifeName, wifeSpentMonth, wifeCumulativeSpent, 'Compras familiares reales pagadas desde la cuenta de ' + wifeName],
    ['Fondo Familiar Disponible en Cuenta de ' + wifeName, wifeTransferredMonth - wifeSpentMonth, wifePendingBalance, 'Fondo familiar disponible en la cuenta de ' + wifeName + ' para próximas compras del hogar']
  ];

  for (var ci = 0; ci < cmrInstallmentRows.length; ci++) {
    escudoRows.push(cmrInstallmentRows[ci]);
  }

  escudoSheet.getRange(1, 1, escudoRows.length, 4).setValues(escudoRows);
  escudoSheet.getRange(1, 1, 1, 4).setFontWeight('bold').setBackground('#0f172a').setFontColor('#ffffff');
  escudoSheet.getRange(2, 1, 1, 4).setFontWeight('bold').setBackground('#1e293b').setFontColor('#ffffff');
  escudoSheet.getRange(3, 1, 1, 4).setFontWeight('bold').setBackground('#dcfce7').setFontColor('#14532d');
  escudoSheet.getRange(8, 1, 1, 4).setFontWeight('bold').setBackground('#fce7f3').setFontColor('#831843');

  // =========================================================================
  // 4. Hoja Prestamos_y_Fijos
  // =========================================================================
  var pfSheet = getOrCreateSheet_(ss, 'Prestamos_y_Fijos');
  var pfRows = [
    ['LIBRO DE PRÉSTAMOS POR CONTACTO Y PLANTILLA DE GASTOS FIJOS', activeYm, '', '', '', '', '', ''],
    ['Persona / Contacto', 'Préstamo Recibido (loan_received)', 'Devolución Pagada (loan_repaid)', 'Préstamo Otorgado (loan_given)', 'Préstamo Cobrado (loan_collected)', 'Debemos (CLP)', 'Nos Deben (CLP)', 'Estado / Última Fecha']
  ];

  var loanKeys = Object.keys(loanLedger).sort();
  if (loanKeys.length === 0) {
    pfRows.push(['Sin préstamos registrados', 0, 0, 0, 0, 0, 0, 'AL DÍA']);
  } else {
    loanKeys.forEach(function (k) {
      var item = loanLedger[k];
      var owedByUs = Math.max(0, Number(item.loan_received || 0) - Number(item.loan_repaid || 0));
      var owedToUs = Math.max(0, Number(item.loan_given || 0) - Number(item.loan_collected || 0));
      var estado = (owedByUs === 0 && owedToUs === 0) ? 'SALDADO (' + item.lastDate + ')' : 'PENDIENTE (' + item.lastDate + ')';
      pfRows.push([
        sanitizeCell_(item.name),
        Number(item.loan_received || 0),
        Number(item.loan_repaid || 0),
        Number(item.loan_given || 0),
        Number(item.loan_collected || 0),
        owedByUs,
        owedToUs,
        sanitizeCell_(estado)
      ]);
    });
  }

  pfRows.push(['', '', '', '', '', '', '', '']);
  pfRows.push(['ID Plantilla', 'Gasto Fijo Mensual', 'Categoría', 'Monto Estimado (CLP)', 'Día Vencimiento', 'Medio Pago Habitual', 'Estado en ' + activeYm, 'Monto Pagado Real (CLP)']);

  var fixedHeaderRowIdx = pfRows.length;
  var templates = (state && state.fixedTemplates) || [];
  templates.forEach(function (tpl) {
    var paidTx = null;
    for (var m = 0; m < monthTxs.length; m++) {
      if (monthTxs[m].fixedTemplateId === tpl.id) {
        paidTx = monthTxs[m];
        break;
      }
    }
    pfRows.push([
      sanitizeCell_(tpl.id || ''),
      sanitizeCell_(tpl.name || ''),
      sanitizeCell_(catMap[tpl.categoryId] || tpl.categoryId || '🏠 Vivienda y Cuentas Fijas'),
      Number(tpl.estimatedAmount || 0),
      'Día ' + (tpl.dayOfMonth || 5),
      sanitizeCell_(PAYMENT_LABELS_[tpl.defaultPaymentMethod] || tpl.defaultPaymentMethod || ''),
      paidTx ? 'PAGADO' : 'PENDIENTE',
      paidTx ? Number(paidTx.amount || 0) : 0
    ]);
  });

  pfSheet.getRange(1, 1, pfRows.length, 8).setValues(pfRows);
  pfSheet.getRange(1, 1, 1, 8).setFontWeight('bold').setBackground('#0f172a').setFontColor('#ffffff');
  pfSheet.getRange(2, 1, 1, 8).setFontWeight('bold').setBackground('#1e293b').setFontColor('#ffffff');
  pfSheet.getRange(fixedHeaderRowIdx, 1, 1, 8).setFontWeight('bold').setBackground('#0f172a').setFontColor('#ffffff');
}

function jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ============================================================================
// AUTOMATIZACIÓN 0 TOKENS: LECTOR DE CORREOS BANCARIOS GMAIL + ATAJO APPLE PAY
// ============================================================================

var PROCESSED_GMAIL_PROP_KEY_ = 'PROCESSED_GMAIL_MSG_IDS_V1';

var SPANISH_MONTHS_MAP_ = {
  ene: '01', enero: '01',
  feb: '02', febrero: '02',
  mar: '03', marzo: '03',
  abr: '04', abril: '04',
  may: '05', mayo: '05',
  jun: '06', junio: '06',
  jul: '07', julio: '07',
  ago: '08', agosto: '08',
  sep: '09', sept: '09', septiembre: '09', setiembre: '09',
  oct: '10', octubre: '10',
  nov: '11', noviembre: '11',
  dic: '12', diciembre: '12'
};

var AUTO_MERCHANT_RULES_ = [
  { cat: 'supermercado', kws: ['lider', 'jumbo', 'santa isabel', 'unimarc', 'tottus', 'acomer', 'alvi', 'mayorista 10', 'erbi', 'ok market', 'oxxo', 'spid', 'supermercado', 'minimarket', 'mirasol', 'sba el quisco', 'comercialmarb', 'vuelta', 'feria', 'carniceria', 'panaderia', 'verduleria', 'amawa', 'tutito'] },
  { cat: 'hija', kws: ['panales', 'pampers', 'huggies', 'babysec', 'opalina', 'colloky', 'limonada', 'pillin', 'ficcus', 'infanti', 'maternal', 'pediatra', 'jardin infantil', 'sala cuna'] },
  { cat: 'gatos_mascotas', kws: ['inmevet', 'superzoo', 'laika', 'braloy', 'pet happy', 'dr pet', 'mascota', 'veterinaria', 'royal canin', 'churu'] },
  { cat: 'salud_farmacia', kws: ['cruz verde', 'salcobrand', 'ahumada', 'dr simi', 'farmacia', 'eco farmacias', 'indisa', 'alemana', 'las condes', 'uc christus', 'davila', 'bupa', 'integramedica', 'redsalud', 'vidaintegra', 'imed', 'bono', 'consulta medica', 'laboratorio'] },
  { cat: 'delivery_salidas', kws: ['uber eats', 'rappi', 'pedidosya', 'pedidos ya', 'justo', 'fudo', 'under matta', 'costabrava', 'restaurante', 'starbucks', 'juan valdez', 'castano', 'subway', 'mcdonald', 'burger king', 'kfc', 'papa john', 'domino', 'melt', 'sushi', 'heladeria', 'cafe', 'rosetta', 'ruki'] },
  { cat: 'transporte', kws: ['uber trip', 'uber rides', 'cabify', 'didi', 'copec', 'shell', 'aramco', 'petrobras', 'enex', 'pronto', 'red movilidad', 'metro', 'carga bip', 'costanera norte', 'rutapass', 'autopase', 'vespucio', 'autopista', 'tag total', 'estacionamiento', 'saba', 'wesmartpark'] },
  { cat: 'hogar_varios', kws: ['sodimac', 'homecenter', 'easy', 'construmart', 'imperial', 'casaideas', 'casa ideas', 'ikea', 'homy', 'ferreteria', 'lavaseco'] },
  { cat: 'suscripciones', kws: ['netflix', 'spotify', 'icloud', 'apple.com/bill', 'itunes.com/bill', 'youtube', 'paramount', 'viacomcbs', 'disney', 'hbo', 'max.com', 'prime video', 'megamedia', 'mega go', 'melimas', 'sosafe', 'imou', 'chatgpt', 'openai', 'claude', 'anthropic', 'google one', 'google play', 'fund las rosas', 'fundacion las rosas'] },
  { cat: 'gustos_personales', kws: ['falabella', 'paris', 'ripley', 'hites', 'zara', 'h&m', 'uniqlo', 'nike', 'adidas', 'decathlon', 'mercado libre', 'mercadolibre', 'mercadopago', 'aliex', 'shein', 'temu', 'buscalibre', 'maconline', 'pcfactory', 'spdigital', 'cinehoyts', 'cinepolis', 'cinemark', 'ticketmaster', 'puntoticket'] },
  { cat: 'vivienda_fijos', kws: ['otrospagos', 'somma', 'enel', 'aguas andinas', 'metrogas', 'lipigas', 'abastible', 'gasco', 'entel', 'wom', 'movistar', 'vtr', 'augustar', 'ohio national', 'metlife', 'chubb', 'seguro'] }
];

function stripAccentsGas_(str) {
  var s = String(str || '');
  if (typeof s.normalize === 'function') {
    return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }
  return s
    .replace(/[áàäâ]/gi, 'a')
    .replace(/[éèëê]/gi, 'e')
    .replace(/[íìïî]/gi, 'i')
    .replace(/[óòöô]/gi, 'o')
    .replace(/[úùüû]/gi, 'u')
    .replace(/ñ/gi, 'n');
}

function stripHtmlToTextGas_(raw) {
  var s = String(raw || '');
  s = s.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, ' ');
  s = s.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, ' ');
  s = s.replace(/&zwj;|&lrm;|&rlm;|\u200d|\u200e|\u200f|\u00ad/gi, '');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|tr|li|h[1-6]|table)>/gi, '\n');
  s = s.replace(/<[^>]+>/g, ' ');
  var entities = {
    '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&apos;': "'",
    '&aacute;': 'á', '&eacute;': 'é', '&iacute;': 'í', '&oacute;': 'ó', '&uacute;': 'ú',
    '&Aacute;': 'Á', '&Eacute;': 'É', '&Iacute;': 'Í', '&Oacute;': 'Ó', '&Uacute;': 'Ú',
    '&ntilde;': 'ñ', '&Ntilde;': 'Ñ', '&ordm;': 'º', '&deg;': '°'
  };
  s = s.replace(/&[a-zA-Z0-9#]+;/g, function (ent) {
    if (entities[ent]) return entities[ent];
    var numMatch = ent.match(/^&#(\d+);$/);
    if (numMatch) return String.fromCharCode(parseInt(numMatch[1], 10));
    return ' ';
  });
  return s.replace(/[ \t\f\v]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}

function parseClpAmountGas_(raw) {
  if (typeof raw === 'number' && isFinite(raw)) {
    return Math.round(Math.abs(raw));
  }
  var s = String(raw || '').trim();
  if (!s) return 0;
  // Quitar prefijos de moneda y espacios
  s = s.replace(/[^\d.,\-]/g, '');
  if (!s) return 0;
  // Si termina en ,00 o .00 con decimales centavos (ej. Apple Pay iOS "15.990,00" o "15990.00")
  if (/,\d{1,2}$/.test(s) && s.indexOf('.') !== -1) {
    s = s.replace(/\./g, '').replace(/,\d{1,2}$/, '');
  } else if (/\.\d{2}$/.test(s) && s.indexOf(',') !== -1) {
    s = s.replace(/,/g, '').replace(/\.\d{2}$/, '');
  } else if (/^\d+,\d{1,2}$/.test(s)) {
    s = s.split(',')[0];
  } else if (/^\d+\.\d{2}$/.test(s)) {
    // 15990.00 (dos decimales) vs 15.990 (tres dígitos = miles en CLP)
    s = s.split('.')[0];
  } else {
    s = s.replace(/[.,]/g, '');
  }
  var n = parseInt(s.replace(/[^\d]/g, ''), 10);
  return isFinite(n) && n > 0 ? n : 0;
}

function parseDateToIsoGas_(rawDate, fallbackIso) {
  var fb = String(fallbackIso || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fb)) {
    fb = new Date().toISOString().slice(0, 10);
  }
  var s = stripAccentsGas_(String(rawDate || '').trim().toLowerCase());
  if (!s) return fb;

  var isoMatch = s.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (isoMatch) return isoMatch[1] + '-' + isoMatch[2] + '-' + isoMatch[3];

  var dmyMatch = s.match(/\b(\d{1,2})[\/\-](\d{1,2})[\/\-](20\d{2}|\d{2})\b/);
  if (dmyMatch) {
    var dd = ('0' + parseInt(dmyMatch[1], 10)).slice(-2);
    var mm = ('0' + parseInt(dmyMatch[2], 10)).slice(-2);
    var yy = dmyMatch[3].length === 2 ? '20' + dmyMatch[3] : dmyMatch[3];
    if (parseInt(mm, 10) >= 1 && parseInt(mm, 10) <= 12 && parseInt(dd, 10) >= 1 && parseInt(dd, 10) <= 31) {
      return yy + '-' + mm + '-' + dd;
    }
  }

  var spanMatch = s.match(/\b(\d{1,2})\s+(?:de\s+)?([a-z]{3,10})\.?(?:\s+de|\s+del)?\s+(20\d{2})\b/);
  if (spanMatch) {
    var mCode = SPANISH_MONTHS_MAP_[spanMatch[2]];
    if (mCode) {
      var d2 = ('0' + parseInt(spanMatch[1], 10)).slice(-2);
      return spanMatch[3] + '-' + mCode + '-' + d2;
    }
  }
  return fb;
}

function daysBetweenIsoGas_(isoA, isoB) {
  var msA = Date.parse(String(isoA || '').slice(0, 10) + 'T00:00:00Z');
  var msB = Date.parse(String(isoB || '').slice(0, 10) + 'T00:00:00Z');
  if (isNaN(msA) || isNaN(msB)) return 999;
  return Math.round(Math.abs(msA - msB) / 86400000);
}

function ensureBaseStateGas_(existing, nowStr) {
  if (existing && typeof existing === 'object') {
    if (!Array.isArray(existing.transactions)) existing.transactions = [];
    if (!existing.deletedTransactionIds) existing.deletedTransactionIds = {};
    if (!Array.isArray(existing.fixedTemplates)) existing.fixedTemplates = [];
    if (!existing.learnedContacts) existing.learnedContacts = {};
    return existing;
  }
  return {
    version: 3,
    familyConfig: {
      husbandName: 'Mauricio',
      wifeName: 'Marie',
      childName: 'Nuestra Hija',
      monthlyIncomeTarget: 2950807,
      monthlySavingsGoal: 250000,
      updatedAt: nowStr
    },
    categories: DEFAULT_CATEGORIES_CATALOG_,
    monthlyBudgets: {},
    fixedTemplates: [],
    deletedFixedTemplateIds: {},
    transactions: [],
    deletedTransactionIds: {},
    patrimonyItems: [],
    deletedPatrimonyIds: {},
    learnedContacts: {},
    sharedIntegrations: {},
    demoCleared: true,
    lastUpdated: nowStr
  };
}

function matchFixedTemplateInGas_(rawDesc, amount, fixedTemplates) {
  if (!Array.isArray(fixedTemplates) || fixedTemplates.length === 0) return null;
  var lower = stripAccentsGas_(String(rawDesc || '').toLowerCase());
  var amt = Math.abs(Number(amount || 0));

  var kwMap = {
    fix_arriendo: ['otrospagos', 'somma', 'arriendo', 'dividendo', 'inmobiliaria'],
    fix_gGCC: ['gasto comun', 'gastos comunes', 'comunidadfeliz', 'edifito', 'kastor'],
    fix_luz: ['enel', 'chilquinta', 'cge', 'cuenta luz', 'recaudacion y pagos de servicios'],
    fix_agua: ['aguas andinas', 'esval', 'cuenta agua'],
    fix_gas: ['metrogas', 'lipigas', 'abastible', 'gasco'],
    fix_internet: ['entel oneclick', 'entel hogar', 'internet hogar', 'movistar hogar', 'vtr', 'entel'],
    fix_khipu_servicios: ['khipu clbs', 'wom spa', 'plan wom'],
    fix_pac_augustar: ['augustar', 'ohio national'],
    fix_pac_metlife_1: ['metlife'],
    fix_pac_metlife_2: ['metlife'],
    fix_pac_oncologico_1: ['salud oncologico', 'oncologico', 'chubb'],
    fix_pac_oncologico_2: ['salud oncologico', 'oncologico', 'chubb'],
    fix_pat_cmr_seg_vida: ['seg vida 7', 'pago automatico 06-12 seg vida'],
    fix_pac_seg_accidentes: ['accidentes personales'],
    fix_pac_seg_proteccion: ['proteccion bancaria'],
    fix_mantencion_cmr: ['servicio administracion'],
    fix_mantencion_bch: ['comision admin. mensual plan cuent'],
    fix_tag_autopistas: ['tag total', 'unired', 'costanera norte', 'rutapass', 'autopase', 'vespucio norte'],
    fix_sub_netflix: ['netflix'],
    fix_sub_megago: ['megamedia', 'mega go'],
    fix_sub_melimas: ['melimas'],
    fix_sub_fundacion_rosas: ['fund las rosas', 'fundacion las rosas', 'flr santiago', 'andes tecnologia'],
    fix_sub_paramount: ['paramount', 'viacomcbs', 'google play'],
    fix_sub_gemini_ultra: ['20 tb', 'google ai ultra', 'apple.com/bill'],
    fix_sub_icloud: ['icloud', 'apple.com/bill'],
    fix_sub_imou: ['imou', 'apple.com/bill'],
    fix_sub_ytmusic: ['youtube music', 'youtube premium'],
    fix_sub_apple_music: ['apple music', 'apple.com/bill'],
    fix_sub_sosafe: ['sosafe', 'apple.com/bill']
  };

  var amountSensitive = {
    fix_pac_metlife_1: true,
    fix_pac_metlife_2: true,
    fix_pac_oncologico_1: true,
    fix_pac_oncologico_2: true,
    fix_sub_gemini_ultra: true,
    fix_sub_icloud: true,
    fix_sub_imou: true,
    fix_sub_apple_music: true,
    fix_sub_sosafe: true
  };

  var bestExplicitTpl = null;
  var bestExplicitDiff = 999999999;
  var bestGenericTpl = null;
  var bestGenericDiff = 999999999;

  for (var i = 0; i < fixedTemplates.length; i++) {
    var tpl = fixedTemplates[i];
    if (!tpl || !tpl.id) continue;
    var kws = kwMap[tpl.id] || [];
    var matchedKw = '';
    for (var j = 0; j < kws.length; j++) {
      if (lower.indexOf(kws[j]) !== -1) {
        matchedKw = kws[j];
        break;
      }
    }
    if (!matchedKw) continue;

    var est = Math.abs(Number(tpl.estimatedAmount || 0));
    var genericGateway =
      matchedKw === 'apple.com/bill' ||
      matchedKw === 'recaudacion y pagos de servicios' ||
      matchedKw === 'google play' ||
      matchedKw === 'entel';

    if (amountSensitive[tpl.id] || genericGateway) {
      if (est > 0 && amt > 0) {
        var tol = matchedKw === 'apple.com/bill' ? Math.max(1200, est * 0.08) : Math.max(6000, est * 0.28);
        var diff = Math.abs(amt - est);
        if (diff > tol) continue;
        if (!genericGateway) {
          if (diff < bestExplicitDiff) {
            bestExplicitDiff = diff;
            bestExplicitTpl = tpl;
          }
        } else if (diff < bestGenericDiff) {
          bestGenericDiff = diff;
          bestGenericTpl = tpl;
        }
        continue;
      }
    }
    return tpl;
  }
  return bestExplicitTpl || bestGenericTpl;
}

function lookupLearnedContactGas_(rawText, state) {
  var lower = stripAccentsGas_(String(rawText || '').toLowerCase()).trim();
  if (!lower) return null;
  var learned = (state && state.learnedContacts) || {};
  var learnedKeys = Object.keys(learned);
  for (var i = 0; i < learnedKeys.length; i++) {
    var k = stripAccentsGas_(learnedKeys[i].toLowerCase()).trim();
    if (k.length >= 3 && lower.indexOf(k) !== -1) {
      var entry = learned[learnedKeys[i]];
      if (typeof entry === 'string') {
        return { categoryId: entry };
      }
      if (entry && typeof entry === 'object') {
        return {
          categoryId: entry.suggestedCategoryId || entry.categoryId || '',
          txType: entry.txType || '',
          loanPerson: entry.loanPerson || ''
        };
      }
    }
  }
  return null;
}

function classifyMerchantCategoryGas_(merchantRaw, state) {
  var lower = stripAccentsGas_(String(merchantRaw || '').toLowerCase()).trim();
  if (!lower) return 'imprevistos';

  // 1. Memoria familiar de contactos aprendidos
  var learnedMatch = lookupLearnedContactGas_(lower, state);
  if (learnedMatch && learnedMatch.categoryId && learnedMatch.categoryId.indexOf('__') !== 0) {
    return learnedMatch.categoryId;
  }

  // 2. Super-Diccionario Chileno Determinista
  for (var r = 0; r < AUTO_MERCHANT_RULES_.length; r++) {
    var rule = AUTO_MERCHANT_RULES_[r];
    for (var w = 0; w < rule.kws.length; w++) {
      if (lower.indexOf(rule.kws[w]) !== -1) {
        return rule.cat;
      }
    }
  }
  return 'imprevistos';
}

function isVistaOrFanAccountGas_(rawText) {
  var s = stripAccentsGas_(String(rawText || '').toLowerCase());
  return /20-?49\b/.test(s) || /cuenta\s+(?:fan|vista)/.test(s);
}

function resolveApplePayMethodGas_(cardRaw, author) {
  var c = stripAccentsGas_(String(cardRaw || '').toLowerCase());
  if (c.indexOf('cmr') !== -1 || c.indexOf('falabella') !== -1 || c.indexOf('mastercard') !== -1 || c.indexOf('4022') !== -1 || c.indexOf('7858') !== -1 || c.indexOf('elite') !== -1) {
    return 'cmr_falabella';
  }
  if (c.indexOf('santander') !== -1 || c.indexOf('mujer') !== -1 || c.indexOf('marie') !== -1) {
    return 'cuenta_mujer';
  }
  if (c.indexOf('fan') !== -1 || c.indexOf('vista') !== -1 || c.indexOf('9054') !== -1 || c.indexOf('2049') !== -1) {
    return 'bch_vista';
  }
  if (c.indexOf('corriente') !== -1 || c.indexOf('2400') !== -1 || c.indexOf('chile') !== -1) {
    return 'bch_ctacte';
  }
  return author === 'ella' ? 'cuenta_mujer' : 'cmr_falabella';
}

function nextYearMonthIsoGas_(isoDate) {
  var m = String(isoDate || '').match(/^(\d{4})-(\d{2})/);
  if (!m) return '';
  var y = parseInt(m[1], 10);
  var mo = parseInt(m[2], 10) + 1;
  if (mo > 12) {
    mo = 1;
    y += 1;
  }
  return y + '-' + ('0' + mo).slice(-2);
}

function gmailFingerprintChannel_(fp) {
  var s = String(fp || '');
  if (!s) return '';
  if (
    s.indexOf('gmail_bch_') === 0 ||
    s.indexOf('gmail_tef_') === 0 ||
    s.indexOf('gmail_khipu_') === 0 ||
    s.indexOf('gmail_cmr_pay_') === 0 ||
    s.indexOf('gmail_bice_') === 0 ||
    s.indexOf('gmail_itau_') === 0
  ) {
    return 'bank';
  }
  if (s.indexOf('gmail_') === 0) {
    return 'receipt';
  }
  return 'other';
}

function integrateAutoTransactionGas_(state, cand, nowStr) {
  var deletedMap = (state && state.deletedTransactionIds) || {};
  if (cand.id && deletedMap[cand.id]) {
    return { added: false, matchedExisting: false, transaction: null };
  }

  var txs = state.transactions || [];
  var candYm = String(cand.date || '').slice(0, 7);

  // 1. Verificar duplicado exacto por ID o bankFingerprint
  for (var i = 0; i < txs.length; i++) {
    var ex = txs[i];
    if (ex.id === cand.id) {
      return { added: false, matchedExisting: true, transaction: ex };
    }
    if (cand.bankFingerprint && ex.bankFingerprint && ex.bankFingerprint === cand.bankFingerprint) {
      return { added: false, matchedExisting: true, transaction: ex };
    }
  }

  // 2. Si enlaza una cuenta fija ya pagada en el mismo mes, no duplicar
  if (cand.fixedTemplateId && candYm) {
    for (var f = 0; f < txs.length; f++) {
      var fTx = txs[f];
      if (fTx.fixedTemplateId === cand.fixedTemplateId && resolveTxYm_(fTx) === candYm) {
        if (cand.reconciled && !fTx.reconciled) {
          fTx.reconciled = true;
          if (cand.bankFingerprint && !fTx.bankFingerprint) fTx.bankFingerprint = cand.bankFingerprint;
          fTx.updatedAt = nowStr;
          return { added: false, matchedExisting: true, changedExisting: true, transaction: fTx };
        }
        return { added: false, matchedExisting: true, transaction: fTx };
      }
    }
  }

  // 3. Calce difuso contra gasto manual o de Apple Pay (±4 días y monto ±3% / $500)
  for (var m = 0; m < txs.length; m++) {
    var mTx = txs[m];
    if (mTx.type !== cand.type) continue;
    var dayDiff = daysBetweenIsoGas_(mTx.date, cand.date);
    if (dayDiff > 4) continue;
    var amtDiff = Math.abs(Number(mTx.amount || 0) - Number(cand.amount || 0));
    var maxAmtTol = Math.max(500, Math.round(Number(cand.amount || 0) * 0.03));
    if (amtDiff > maxAmtTol) continue;

    // Si ambos vienen del mismo canal de correo con distinto fingerprint el mismo día (ej. 2 viajes Uber mismo monto), conservar ambos;
    // pero si uno es recibo de comercio (Apple/Flow/Sencillito) y el otro es aviso de cargo bancario del mismo gasto, sí fusionar.
    if (cand.sourceKind === 'gmail' && mTx.bankFingerprint && cand.bankFingerprint && mTx.bankFingerprint !== cand.bankFingerprint && String(mTx.id || '').indexOf('tx_gmail_') === 0) {
      var chExisting = gmailFingerprintChannel_(mTx.bankFingerprint);
      var chCand = gmailFingerprintChannel_(cand.bankFingerprint);
      if (chExisting === chCand) {
        continue;
      }
    }

    // Si es Apple Pay entrando menos de 3 minutos después de un Apple Pay idéntico en el mismo comercio, bloquear doble disparo
    if (cand.sourceKind === 'apple_pay' && String(mTx.id || '').indexOf('tx_apay_') === 0) {
      var mLower = stripAccentsGas_(String(mTx.note || '').toLowerCase());
      var cLower = stripAccentsGas_(String(cand.merchantRaw || cand.note || '').toLowerCase());
      if (mLower === cLower && dayDiff === 0 && amtDiff === 0) {
        return { added: false, matchedExisting: true, transaction: mTx };
      }
      continue;
    }

    // Enlazar movimiento manual / Apple Pay con comprobante de Gmail sin duplicar
    var updatedExisting = false;
    if (cand.reconciled && !mTx.reconciled) {
      mTx.reconciled = true;
      updatedExisting = true;
    }
    if (cand.bankFingerprint && !mTx.bankFingerprint) {
      mTx.bankFingerprint = cand.bankFingerprint;
      updatedExisting = true;
    }
    if (cand.fixedTemplateId && !mTx.fixedTemplateId) {
      mTx.fixedTemplateId = cand.fixedTemplateId;
      updatedExisting = true;
    }
    if (updatedExisting) {
      mTx.updatedAt = nowStr;
    }
    return { added: false, matchedExisting: true, changedExisting: updatedExisting, transaction: mTx };
  }

  var finalTx = {
    id: cand.id,
    date: cand.date,
    type: cand.type,
    amount: cand.amount,
    categoryId: cand.categoryId,
    paymentMethod: cand.paymentMethod,
    author: cand.author || 'el',
    note: cand.note,
    reconciled: Boolean(cand.reconciled),
    createdAt: nowStr,
    updatedAt: nowStr
  };
  if (cand.bankFingerprint) finalTx.bankFingerprint = cand.bankFingerprint;
  if (cand.fixedTemplateId) finalTx.fixedTemplateId = cand.fixedTemplateId;
  if (cand.loanPerson) finalTx.loanPerson = cand.loanPerson;
  if (cand.budgetMonth) finalTx.budgetMonth = cand.budgetMonth;

  txs.push(finalTx);
  return { added: true, matchedExisting: false, transaction: finalTx };
}

function processApplePayPayload_(existingState, body, nowStr) {
  var state = ensureBaseStateGas_(existingState, nowStr);
  var amount = parseClpAmountGas_(body && (body.amount || body.monto || body.value));
  if (!(amount > 0)) {
    return { status: 'error', message: 'Monto de Apple Pay inválido o vacío.' };
  }
  var merchant = String((body && (body.merchant || body.comercio || body.name || body.note)) || 'Compra Apple Pay').trim();
  var rawAuthor = String((body && (body.author || body.user || body.autor)) || 'el').trim().toLowerCase();
  var author = (rawAuthor === 'ella' || rawAuthor === 'marie') ? 'ella' : 'el';
  var card = String((body && (body.card || body.tarjeta || body.pass || body.paymentMethod)) || '').trim();
  var paymentMethod = PAYMENT_LABELS_[card] ? card : resolveApplePayMethodGas_(card, author);
  var dateIso = parseDateToIsoGas_(body && body.date, nowStr.slice(0, 10));

  var matchedFixed = matchFixedTemplateInGas_(merchant, amount, state.fixedTemplates);
  var categoryId = matchedFixed ? (matchedFixed.categoryId || 'vivienda_fijos') : classifyMerchantCategoryGas_(merchant, state);

  var slug = stripAccentsGas_(merchant.toLowerCase()).replace(/[^a-z0-9]+/g, '_').slice(0, 24) || 'compra';
  var txId = 'tx_apay_' + dateIso.replace(/-/g, '') + '_' + amount + '_' + slug + '_' + nowStr.slice(11, 19).replace(/:/g, '');

  var cand = {
    id: txId,
    date: dateIso,
    type: 'expense',
    amount: amount,
    categoryId: categoryId,
    paymentMethod: paymentMethod,
    author: author,
    merchantRaw: '[Apple Pay] ' + merchant,
    note: '[Apple Pay] ' + merchant,
    reconciled: false,
    fixedTemplateId: matchedFixed ? matchedFixed.id : null,
    sourceKind: 'apple_pay'
  };

  var res = integrateAutoTransactionGas_(state, cand, nowStr);
  return {
    status: 'ok',
    added: res.added,
    matchedExisting: res.matchedExisting,
    changed: Boolean(res.added || res.changedExisting),
    transaction: res.transaction,
    state: state
  };
}

/**
 * Parsea un correo bancario/recibo real y devuelve 0, 1 o más candidatos de transacción deterministas (0 tokens).
 */
function parseBankEmailToCandidatesGas_(subjectRaw, fromRaw, msgDateIso, rawHtmlOrText, msgId, state) {
  var subj = String(subjectRaw || '').trim();
  var subjLower = stripAccentsGas_(subj.toLowerCase());
  var fromLower = stripAccentsGas_(String(fromRaw || '').toLowerCase());
  var text = stripHtmlToTextGas_(rawHtmlOrText);
  var textNorm = text.replace(/\s+/g, ' ').trim();
  var safeMsgId = String(msgId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'msg';
  var wifeName = stripAccentsGas_(String((state && state.familyConfig && state.familyConfig.wifeName) || 'Marie').toLowerCase());
  var out = [];

  // 0. Ignorar traspasos entre cuentas propias de Mauricio (Cta. Cte. <-> Cuenta FAN)
  if (subjLower.indexOf('transferencia entre mis cuentas') !== -1) {
    return out;
  }

  // 1. Banco de Chile — Cargo en Cuenta (compras débito / cargos online)
  if (fromLower.indexOf('bancochile') !== -1 && subjLower.indexOf('cargo en cuenta') !== -1) {
    var mCargo = textNorm.match(/compra por\s+\$([\d.,]+)\s+con cargo a\s+Cuenta\s+([*\d]+)\s+en\s+(.+?)\s+el\s+(\d{2}\/\d{2}\/\d{4})/i);
    if (mCargo) {
      var amt1 = parseClpAmountGas_(mCargo[1]);
      var acct1 = String(mCargo[2] || '');
      var merch1 = String(mCargo[3] || '').trim();
      var dt1 = parseDateToIsoGas_(mCargo[4], msgDateIso);
      var pm1 = acct1.indexOf('2049') !== -1 ? 'bch_vista' : 'bch_ctacte';
      if (amt1 > 0) {
        var tpl1 = matchFixedTemplateInGas_(merch1, amt1, state.fixedTemplates);
        var cat1 = tpl1 ? (tpl1.categoryId || 'vivienda_fijos') : classifyMerchantCategoryGas_(merch1, state);
        out.push({
          id: 'tx_gmail_' + safeMsgId,
          date: dt1,
          type: 'expense',
          amount: amt1,
          categoryId: cat1,
          paymentMethod: pm1,
          author: 'el',
          note: '[Auto] ' + (tpl1 ? tpl1.name : merch1),
          reconciled: true,
          fixedTemplateId: tpl1 ? tpl1.id : null,
          bankFingerprint: 'gmail_bch_cargo_' + safeMsgId,
          sourceKind: 'gmail'
        });
      }
    }
    return out;
  }

  // 2. Banco de Chile — Pago de Tarjeta CMR ("Transferencias de Fondos a Tarjeta Cmr")
  if (fromLower.indexOf('bancochile') !== -1 && subjLower.indexOf('tarjeta cmr') !== -1) {
    var mCmrAmt = textNorm.match(/Monto\s+\$([\d.,]+)/i);
    var mCmrDate = textNorm.match(/Fecha\s+(\d{2}\/\d{2}\/\d{4})/i);
    var amtCmr = mCmrAmt ? parseClpAmountGas_(mCmrAmt[1]) : 0;
    if (amtCmr > 0) {
      var dtCmr = mCmrDate ? parseDateToIsoGas_(mCmrDate[1], msgDateIso) : msgDateIso;
      var pmCmr = isVistaOrFanAccountGas_(textNorm) ? 'bch_vista' : 'bch_ctacte';
      out.push({
        id: 'tx_gmail_' + safeMsgId,
        date: dtCmr,
        type: 'cmr_payment',
        amount: amtCmr,
        categoryId: 'pago_tarjeta_cmr',
        paymentMethod: pmCmr,
        author: 'el',
        note: '[Auto] Pago Facturación Tarjeta CMR',
        reconciled: true,
        bankFingerprint: 'gmail_cmr_pay_' + safeMsgId,
        sourceKind: 'gmail'
      });
    }
    return out;
  }

  // 3. Banco de Chile — Transferencias a Khipu (ej. Plan Celular Marie WOM)
  if (fromLower.indexOf('bancochile') !== -1 && subjLower.indexOf('khipu') !== -1) {
    var mKhAmt = textNorm.match(/Monto\s+\$([\d.,]+)/i);
    var mKhDate = textNorm.match(/Fecha\s+(\d{2}\/\d{2}\/\d{4})/i);
    var mKhMsg = textNorm.match(/Mensaje\s+(.+?)(?:Sigue estos consejos|Por tu seguridad|$)/i);
    var amtKh = mKhAmt ? parseClpAmountGas_(mKhAmt[1]) : 0;
    if (amtKh > 0) {
      var dtKh = mKhDate ? parseDateToIsoGas_(mKhDate[1], msgDateIso) : msgDateIso;
      var pmKh = isVistaOrFanAccountGas_(textNorm) ? 'bch_vista' : 'bch_ctacte';
      var khConcept = mKhMsg ? mKhMsg[1].trim() : 'Pago Khipu';
      var tplKh = matchFixedTemplateInGas_('khipu clbs ' + khConcept, amtKh, state.fixedTemplates);
      out.push({
        id: 'tx_gmail_' + safeMsgId,
        date: dtKh,
        type: 'expense',
        amount: amtKh,
        categoryId: tplKh ? (tplKh.categoryId || 'vivienda_fijos') : classifyMerchantCategoryGas_(khConcept, state),
        paymentMethod: pmKh,
        author: 'el',
        note: '[Auto] ' + (tplKh ? tplKh.name : ('Khipu: ' + khConcept.slice(0, 50))),
        reconciled: true,
        fixedTemplateId: tplKh ? tplKh.id : null,
        bankFingerprint: 'gmail_khipu_' + safeMsgId,
        sourceKind: 'gmail'
      });
    }
    return out;
  }

  // 4. Banco de Chile — Transferencia a Terceros (Aportes a Marie, Favores Mamá o Terceros)
  if (fromLower.indexOf('bancochile') !== -1 && subjLower.indexOf('transferencia a terceros') !== -1) {
    var mTefAmt = textNorm.match(/Monto\s+\$([\d.,]+)/i);
    var mTefDest = textNorm.match(/Destino\s+Nombre y Apellido\s+(.+?)\s+Rut\s+([\dkK.\-]+)/i);
    var mTefOrig = textNorm.match(/Origen\s+Tipo de Cuenta\s+(.+?)\s+N[º°o]?\s*de Cuenta\s+([\d\-]+)/i);
    var mTefMsg = textNorm.match(/Mensaje\s*(.*?)\s*Fecha y Hora:/i);
    var amtTef = mTefAmt ? parseClpAmountGas_(mTefAmt[1]) : 0;
    if (amtTef > 0 && mTefDest) {
      var destName = mTefDest[1].trim();
      var destLower = stripAccentsGas_(destName.toLowerCase());
      var msgNote = mTefMsg && mTefMsg[1] ? mTefMsg[1].trim() : '';
      var msgLower = stripAccentsGas_(msgNote.toLowerCase());
      var pmTef = (mTefOrig && stripAccentsGas_(mTefOrig[1].toLowerCase()).indexOf('vista') !== -1) ? 'bch_vista' : 'bch_ctacte';

      // A) Aporte al Fondo Familiar de Marie
      var learnedTef = lookupLearnedContactGas_(destName + ' ' + msgNote, state);
      if (
        destLower.indexOf('marie') !== -1 ||
        (wifeName && wifeName.length > 2 && destLower.indexOf(wifeName) !== -1) ||
        (learnedTef && learnedTef.txType === 'transfer_wife')
      ) {
        out.push({
          id: 'tx_gmail_' + safeMsgId,
          date: msgDateIso,
          type: 'transfer_wife',
          amount: amtTef,
          categoryId: 'traspaso_interno',
          paymentMethod: pmTef,
          author: 'el',
          note: '[Auto] Aporte a Fondo Familiar de Marie' + (msgNote ? ' (' + msgNote + ')' : ''),
          reconciled: true,
          bankFingerprint: 'gmail_tef_marie_' + safeMsgId,
          sourceKind: 'gmail'
        });
        return out;
      }

      // B) Encargos / favores reembolsables (ej. Soluciones Estructurales / Mamá o contactos marcados como loan_given) -> No infla gasto
      var isLoanContact =
        (learnedTef && (learnedTef.txType === 'loan_given' || learnedTef.categoryId === '__loan_given__' || learnedTef.categoryId === 'prestamo_vaca')) ||
        destLower.indexOf('soluciones estructurales') !== -1 ||
        /\b(?:encargo|prestamo)\s+mama\b/.test(msgLower);
      if (isLoanContact) {
        var loanOwner = (learnedTef && learnedTef.loanPerson) || 'Mamá';
        out.push({
          id: 'tx_gmail_' + safeMsgId,
          date: msgDateIso,
          type: 'loan_given',
          amount: amtTef,
          categoryId: 'prestamo_vaca',
          paymentMethod: pmTef,
          author: 'el',
          loanPerson: loanOwner,
          note: '[Auto] Encargo ' + loanOwner + ' — ' + destName + (msgNote ? ' (' + msgNote + ')' : ''),
          reconciled: true,
          bankFingerprint: 'gmail_tef_loan_' + safeMsgId,
          sourceKind: 'gmail'
        });
        return out;
      }

      // C) Otros terceros (usa contactos aprendidos o Imprevistos para revisión rápida)
      var catTef = classifyMerchantCategoryGas_(destName + ' ' + msgNote, state);
      out.push({
        id: 'tx_gmail_' + safeMsgId,
        date: msgDateIso,
        type: 'expense',
        amount: amtTef,
        categoryId: catTef,
        paymentMethod: pmTef,
        author: 'el',
        note: '[Auto] Transferencia a ' + destName + (msgNote ? ' — ' + msgNote : ''),
        reconciled: true,
        bankFingerprint: 'gmail_tef_' + safeMsgId,
        sourceKind: 'gmail'
      });
    }
    return out;
  }

  // 5. Banco BICE — Orden de Pago por Nómina (Sueldo Vias SpA; si llega del 25 al 31 financia el mes siguiente)
  if (fromLower.indexOf('bancobice') !== -1 && subjLower.indexOf('orden de pago por nomina') !== -1) {
    var mNomAmt = textNorm.match(/Monto:\s*\$?([\d.,]+)/i);
    var mNomDate = textNorm.match(/Fecha de Pago:\s*(\d{2}[\-\/]\d{2}[\-\/]\d{4})/i);
    var amtNom = mNomAmt ? parseClpAmountGas_(mNomAmt[1]) : 0;
    if (amtNom > 0) {
      var dtNom = mNomDate ? parseDateToIsoGas_(mNomDate[1], msgDateIso) : msgDateIso;
      var dayNom = parseInt(String(dtNom).slice(8, 10), 10) || 1;
      var candNom = {
        id: 'tx_gmail_' + safeMsgId,
        date: dtNom,
        type: 'income',
        amount: amtNom,
        categoryId: 'ingreso_sueldo',
        paymentMethod: 'bch_ctacte',
        author: 'el',
        note: '[Auto] Sueldo Nómina Vias SpA',
        reconciled: true,
        bankFingerprint: 'gmail_bice_nomina_' + safeMsgId,
        sourceKind: 'gmail'
      };
      if (dayNom >= 25) {
        candNom.budgetMonth = nextYearMonthIsoGas_(dtNom);
      }
      out.push(candNom);
    }
    return out;
  }

  // 6. Apple — "Tu recibo de Apple" (Gemini/20TB, iCloud+, Imou, Apple Music, SOSAFE)
  if (fromLower.indexOf('email.apple.com') !== -1 && subjLower.indexOf('tu recibo de apple') !== -1) {
    var mApTotal =
      textNorm.match(/\bTOTAL\s*\$([\d.,]+)/i) ||
      textNorm.match(/(?:Visa|Mastercard|Apple\s+Pay|Debito|Débito)\s*[•.\-\s]*\d{4}\s*\$([\d.,]+)/i);
    var amtAp = mApTotal ? parseClpAmountGas_(mApTotal[1]) : 0;
    if (amtAp > 0) {
      var mApDate = textNorm.match(/(?:Factura|FECHA DEL RECIBO)\s+(\d{1,2}(?:\s+de\s+[a-zA-Z]+\s+de\s+20\d{2}|\/\d{2}\/20\d{2}))/i);
      var dtAp = mApDate ? parseDateToIsoGas_(mApDate[1], msgDateIso) : msgDateIso;
      var tplAp = matchFixedTemplateInGas_('apple.com/bill ' + textNorm.slice(0, 600), amtAp, state.fixedTemplates);
      out.push({
        id: 'tx_gmail_' + safeMsgId,
        date: dtAp,
        type: 'expense',
        amount: amtAp,
        categoryId: tplAp ? (tplAp.categoryId || 'suscripciones') : 'suscripciones',
        paymentMethod: tplAp ? (tplAp.defaultPaymentMethod || 'bch_vista') : 'bch_vista',
        author: 'el',
        note: '[Auto] ' + (tplAp ? tplAp.name : 'Suscripción Apple'),
        reconciled: true,
        fixedTemplateId: tplAp ? tplAp.id : null,
        bankFingerprint: 'gmail_apple_' + safeMsgId,
        sourceKind: 'gmail'
      });
    }
    return out;
  }

  // 7. Google Play — "El recibo de tu pedido de Google Play" (ej. Paramount+)
  if (fromLower.indexOf('googleplay') !== -1 && subjLower.indexOf('recibo de tu pedido') !== -1) {
    var mGpTotal = textNorm.match(/Total:\s*\$([\d.,]+)/i);
    var amtGp = mGpTotal ? parseClpAmountGas_(mGpTotal[1]) : 0;
    if (amtGp > 0) {
      var tplGp = matchFixedTemplateInGas_('google play ' + textNorm.slice(0, 500), amtGp, state.fixedTemplates);
      out.push({
        id: 'tx_gmail_' + safeMsgId,
        date: msgDateIso,
        type: 'expense',
        amount: amtGp,
        categoryId: tplGp ? (tplGp.categoryId || 'suscripciones') : 'suscripciones',
        paymentMethod: tplGp ? (tplGp.defaultPaymentMethod || 'bch_vista') : 'bch_vista',
        author: 'el',
        note: '[Auto] ' + (tplGp ? tplGp.name : 'Suscripción Google Play'),
        reconciled: true,
        fixedTemplateId: tplGp ? tplGp.id : null,
        bankFingerprint: 'gmail_gplay_' + safeMsgId,
        sourceKind: 'gmail'
      });
    }
    return out;
  }

  // 8. Flow.cl — "Aviso de pago automático - Flow" (ej. Mega GO)
  if (fromLower.indexOf('flow.cl') !== -1 && subjLower.indexOf('pago automatico') !== -1) {
    var mFlAmt = textNorm.match(/Monto:\s*\$?([\d.,]+)\s*CLP/i);
    var mFlDate = textNorm.match(/Fecha y hora:\s*(\d{2}[\-\/]\d{2}[\-\/]\d{4})/i);
    var mFlConcept = textNorm.match(/Concepto:\s*(.+?)(?:N[º°] Orden|El cargo|$)/i);
    var amtFl = mFlAmt ? parseClpAmountGas_(mFlAmt[1]) : 0;
    if (amtFl > 0) {
      var dtFl = mFlDate ? parseDateToIsoGas_(mFlDate[1], msgDateIso) : msgDateIso;
      var conceptFl = mFlConcept ? mFlConcept[1].trim() : 'Pago Automático Flow';
      var tplFl = matchFixedTemplateInGas_(conceptFl + ' megamedia', amtFl, state.fixedTemplates);
      out.push({
        id: 'tx_gmail_' + safeMsgId,
        date: dtFl,
        type: 'expense',
        amount: amtFl,
        categoryId: tplFl ? (tplFl.categoryId || 'suscripciones') : classifyMerchantCategoryGas_(conceptFl, state),
        paymentMethod: tplFl ? (tplFl.defaultPaymentMethod || 'bch_vista') : 'bch_vista',
        author: 'el',
        note: '[Auto] ' + (tplFl ? tplFl.name : conceptFl.slice(0, 60)),
        reconciled: true,
        fixedTemplateId: tplFl ? tplFl.id : null,
        bankFingerprint: 'gmail_flow_' + safeMsgId,
        sourceKind: 'gmail'
      });
    }
    return out;
  }

  // 9. VirtualPOS — "Comprobante de pago" (ej. PAT Fundación Las Rosas)
  if (fromLower.indexOf('virtualpos') !== -1 && subjLower.indexOf('comprobante de pago') !== -1) {
    var mVpAmt = textNorm.match(/pago por\s+\$([\d.,]+)/i);
    var mVpDate = textNorm.match(/Con fecha\s+(\d{2}\/\d{2}\/\d{4})/i);
    var mVpDest = textNorm.match(/entregado a\s+([^,]+),/i);
    var amtVp = mVpAmt ? parseClpAmountGas_(mVpAmt[1]) : 0;
    if (amtVp > 0) {
      var dtVp = mVpDate ? parseDateToIsoGas_(mVpDate[1], msgDateIso) : msgDateIso;
      var destVp = mVpDest ? mVpDest[1].trim() : 'Suscripción PAT VirtualPOS';
      var tplVp = matchFixedTemplateInGas_(destVp + ' fundacion las rosas', amtVp, state.fixedTemplates);
      out.push({
        id: 'tx_gmail_' + safeMsgId,
        date: dtVp,
        type: 'expense',
        amount: amtVp,
        categoryId: tplVp ? (tplVp.categoryId || 'suscripciones') : 'suscripciones',
        paymentMethod: tplVp ? (tplVp.defaultPaymentMethod || 'cmr_falabella') : 'cmr_falabella',
        author: 'el',
        note: '[Auto] ' + (tplVp ? tplVp.name : destVp),
        reconciled: true,
        fixedTemplateId: tplVp ? tplVp.id : null,
        bankFingerprint: 'gmail_vpos_' + safeMsgId,
        sourceKind: 'gmail'
      });
    }
    return out;
  }

  // 10. Unired — "Comprobante de Pago" (ej. Autopistas TAG)
  if (fromLower.indexOf('unired.pagototal.cl') !== -1 && subjLower.indexOf('comprobante de pago') !== -1) {
    var mUnAmt = textNorm.match(/TOTAL PAGADO\s*:?\s*\$([\d.,]+)/i);
    var amtUn = mUnAmt ? parseClpAmountGas_(mUnAmt[1]) : 0;
    if (amtUn > 0) {
      var tplUn = matchFixedTemplateInGas_('unired tag total', amtUn, state.fixedTemplates);
      out.push({
        id: 'tx_gmail_' + safeMsgId,
        date: msgDateIso,
        type: 'expense',
        amount: amtUn,
        categoryId: tplUn ? (tplUn.categoryId || 'transporte') : 'transporte',
        paymentMethod: tplUn ? (tplUn.defaultPaymentMethod || 'cmr_falabella') : 'cmr_falabella',
        author: 'el',
        note: '[Auto] ' + (tplUn ? tplUn.name : 'Pago Cuentas Unired'),
        reconciled: true,
        fixedTemplateId: tplUn ? tplUn.id : null,
        bankFingerprint: 'gmail_unired_' + safeMsgId,
        sourceKind: 'gmail'
      });
    }
    return out;
  }

  // 11. Sencillito — "Tu comprobante Sencillito.com" (desglose por empresa: Enel, Aguas Andinas, Autopistas)
  if (fromLower.indexOf('sencillito.com') !== -1 && subjLower.indexOf('tu comprobante sencillito') !== -1) {
    var itemRegex = /Empresa\s+(.+?)\s+Cliente\s+[\dkK.\-]+\s+\$([\d.,]+)\s+Id Trx:\s*(\d+)/gi;
    var matchItem;
    var pmSen = isVistaOrFanAccountGas_(textNorm) ? 'bch_vista' : 'bch_ctacte';
    while ((matchItem = itemRegex.exec(textNorm)) !== null) {
      var empName = matchItem[1].trim();
      var empAmt = parseClpAmountGas_(matchItem[2]);
      var trxId = matchItem[3];
      if (empAmt > 0) {
        var tplSen = matchFixedTemplateInGas_(empName, empAmt, state.fixedTemplates);
        out.push({
          id: 'tx_gmail_' + safeMsgId + '_' + trxId,
          date: msgDateIso,
          type: 'expense',
          amount: empAmt,
          categoryId: tplSen ? (tplSen.categoryId || 'vivienda_fijos') : classifyMerchantCategoryGas_(empName, state),
          paymentMethod: pmSen,
          author: 'el',
          note: '[Auto] ' + (tplSen ? tplSen.name : ('Sencillito: ' + empName)),
          reconciled: true,
          fixedTemplateId: tplSen ? tplSen.id : null,
          bankFingerprint: 'gmail_sencillito_' + trxId,
          sourceKind: 'gmail'
        });
      }
    }
    return out;
  }

  // 12. Itaú Empresas — Comprobante de Transferencia a Terceros entrante (ej. Vías SpA: Bono, Anticipo, Retiro)
  if (fromLower.indexOf('itau.cl') !== -1 && subjLower.indexOf('transferencia') !== -1) {
    var mItAmt = textNorm.match(/Monto de transferencia\s+\$\s*([\d.,]+)/i);
    var mItDate = textNorm.match(/Fecha de la transacci[oó]n:\s*(\d{2}\/\d{2}\/\d{4})/i);
    var mItSender = textNorm.match(/realizada por\s+([^.\n]+?)\s*(?:\.|Monto)/i);
    var mItMsg = textNorm.match(/Mensaje de [^:]+:\s*(.+?)\s*Datos de/i);
    var amtIt = mItAmt ? parseClpAmountGas_(mItAmt[1]) : 0;
    if (amtIt > 0) {
      var dtIt = mItDate ? parseDateToIsoGas_(mItDate[1], msgDateIso) : msgDateIso;
      var senderIt = mItSender ? mItSender[1].trim() : 'Itaú Empresas';
      var msgIt = mItMsg ? mItMsg[1].trim() : '';
      var msgItLower = stripAccentsGas_(msgIt.toLowerCase());
      var senderItLower = stripAccentsGas_(senderIt.toLowerCase());
      var isExtraBonus = /(?:bono|incentivo|premio|aguinaldo|comision|extra)/.test(msgItLower);
      var catIt = isExtraBonus || senderItLower.indexOf('vias') === -1 ? 'ingreso_extra' : 'ingreso_sueldo';
      var pmIt = isVistaOrFanAccountGas_(textNorm) ? 'bch_vista' : 'bch_ctacte';
      out.push({
        id: 'tx_gmail_' + safeMsgId,
        date: dtIt,
        type: 'income',
        amount: amtIt,
        categoryId: catIt,
        paymentMethod: pmIt,
        author: 'el',
        note: '[Auto] Abono ' + senderIt + (msgIt ? ' — ' + msgIt : ''),
        reconciled: true,
        bankFingerprint: 'gmail_itau_' + safeMsgId,
        sourceKind: 'gmail'
      });
    }
    return out;
  }

  return out;
}

function loadProcessedGmailIdsGas_() {
  try {
    var props = PropertiesService.getScriptProperties();
    var raw = props.getProperty(PROCESSED_GMAIL_PROP_KEY_);
    var arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch (e) {
    return [];
  }
}

function saveProcessedGmailIdsGas_(idsArray) {
  try {
    var trimmed = (idsArray || []).slice(-450);
    PropertiesService.getScriptProperties().setProperty(PROCESSED_GMAIL_PROP_KEY_, JSON.stringify(trimmed));
  } catch (e) {}
}

function scanGmailIntoState_(existingState, daysBack, nowStr) {
  var state = ensureBaseStateGas_(existingState, nowStr);
  var days = Math.max(1, Math.min(30, Number(daysBack || 7)));
  var query =
    'newer_than:' + days + 'd (' +
    'from:enviodigital@bancochile.cl OR ' +
    'from:serviciodetransferencias@bancochile.cl OR ' +
    'from:biceinforma@bancobice.cl OR ' +
    'from:itauempresas@itau.cl OR ' +
    'from:no_reply@email.apple.com OR ' +
    'from:googleplay-noreply@google.com OR ' +
    'from:info@flow.cl OR ' +
    'from:virtualpos.info OR ' +
    'from:comprobante@unired.pagototal.cl OR ' +
    'from:no-reply@sencillito.com' +
    ')';

  var threads = GmailApp.search(query, 0, 50);
  var processedIds = loadProcessedGmailIdsGas_();
  var processedSet = {};
  for (var p = 0; p < processedIds.length; p++) {
    processedSet[processedIds[p]] = true;
  }

  var importedCount = 0;
  var reconciledCount = 0;
  var scannedMessages = 0;
  var anyStateChanged = false;

  for (var t = threads.length - 1; t >= 0; t--) {
    var msgs = threads[t].getMessages();
    for (var m = 0; m < msgs.length; m++) {
      var msg = msgs[m];
      var msgId = msg.getId();
      if (processedSet[msgId]) continue;

      scannedMessages++;
      var msgDateObj = msg.getDate();
      var msgDateIso = Utilities.formatDate(msgDateObj, Session.getScriptTimeZone() || 'America/Santiago', 'yyyy-MM-dd');
      var bodySource = msg.getBody() || msg.getPlainBody() || '';
      var candidates = parseBankEmailToCandidatesGas_(
        msg.getSubject(),
        msg.getFrom(),
        msgDateIso,
        bodySource,
        msgId,
        state
      );

      for (var c = 0; c < candidates.length; c++) {
        var res = integrateAutoTransactionGas_(state, candidates[c], nowStr);
        if (res.added) {
          importedCount++;
          anyStateChanged = true;
        } else if (res.changedExisting) {
          reconciledCount++;
          anyStateChanged = true;
        }
      }

      processedSet[msgId] = true;
      processedIds.push(msgId);
    }
  }

  if (scannedMessages > 0) {
    saveProcessedGmailIdsGas_(processedIds);
  }

  return {
    state: state,
    importedCount: importedCount,
    reconciledCount: reconciledCount,
    scannedMessages: scannedMessages,
    changed: anyStateChanged
  };
}

/**
 * Función ejecutada automáticamente cada 1 hora por el Trigger de Google Apps Script (0 tokens, Mac apagado).
 */
function syncBankEmailsFromGmail() {
  var lock = LockService.getScriptLock();
  try {
    if (!lock.tryLock(10000)) return;
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var dbSheet = getOrCreateDbSheet_(ss);
    var dbData = readDbStateFromSheet_(dbSheet);
    var nowStr = new Date().toISOString();
    var res = scanGmailIntoState_(dbData.state, 7, nowStr);
    if (res.changed) {
      res.state.lastUpdated = nowStr;
      writeDbStateToSheet_(dbSheet, res.state, nowStr);
      updateReadableSheets_(ss, res.state);
    }
    Logger.log(
      'Finanzas Familiar Auto-Gmail: revisados=' + res.scannedMessages +
      ', nuevos=' + res.importedCount +
      ', conciliados=' + res.reconciledCount
    );
  } finally {
    try {
      lock.releaseLock();
    } catch (ignore) {}
  }
}

/**
 * EJECUTAR UNA SOLA VEZ EN APPS SCRIPT:
 * Autoriza lectura de Gmail, crea el disparador automático cada 1 hora y realiza la primera importación.
 */
function instalarAutomatizacionDiariaGmail() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'syncBankEmailsFromGmail') {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  ScriptApp.newTrigger('syncBankEmailsFromGmail')
    .timeBased()
    .everyHours(1)
    .create();

  syncBankEmailsFromGmail();
  Logger.log('✅ Automatización instalada con éxito: Gmail se sincronizará cada 1 hora (0 tokens).');
}
