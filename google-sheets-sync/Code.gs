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
 * 9. Pega esa URL en la pestaña "☁️ iPhone & IA" de tu App Finanzas Familiar y envíale el Link Mágico por WhatsApp a Marie. ¡Listo!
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
    lock.waitLock(10000);
    var rawContents = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    var body = JSON.parse(rawContents);
    var incoming = body && body.payload ? body.payload : body;

    if (!incoming || typeof incoming !== 'object') {
      return jsonResponse_({ status: 'error', message: 'Sin payload' });
    }

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var dbSheet = getOrCreateDbSheet_(ss);
    var existing = null;
    try {
      var dbData = readDbStateFromSheet_(dbSheet);
      existing = dbData.state;
    } catch (parseErr) {
      existing = null;
    }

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

    var merged = mergeFamilyStates_(existing, incoming);
    var nowStr = new Date().toISOString();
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
