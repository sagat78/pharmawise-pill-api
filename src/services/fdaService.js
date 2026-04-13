const axios = require('axios');

// ─── helpers ────────────────────────────────────────────────────────────────

function encodeQ(val) {
  return encodeURIComponent(`"${val}"`);
}

async function tryStrategy(label, fn) {
  try {
    const result = await fn();
    if (result) {
      console.log(`FDA lookup: ${label} succeeded`);
      return result;
    }
    console.log(`FDA lookup: ${label} — no match`);
  } catch (err) {
    if (err.response?.status === 404) {
      console.log(`FDA lookup: ${label} — 404`);
    } else {
      console.warn(`FDA lookup: ${label} error — ${err.message}`);
    }
  }
  return null;
}

// ─── Strategy 1 ─────────────────────────────────────────────────────────────
// openFDA NDC endpoint by generic_name + dosage_form
// Works reliably for all indexed generics and brand names.
async function queryNdcByName(drugName, shape) {
  const dosageForm = shape === 'capsule' ? 'CAPSULE' : null;
  let search = `generic_name:${encodeQ(drugName)}`;
  if (dosageForm) search += `+AND+dosage_form:${dosageForm}`;

  const url = `https://api.fda.gov/drug/ndc.json?search=${search}&limit=5`;
  const response = await axios.get(url);
  const results = response.data.results?.filter((r) => r.finished);
  if (!results?.length) return null;

  const top = results[0];
  const name = top.brand_name || top.generic_name || null;
  const dosage = top.active_ingredients
    ? top.active_ingredients.map((i) => `${i.name} ${i.strength}`).join(', ')
    : null;

  return name ? { brand_name: name, active_ingredients: dosage } : null;
}

// ─── Strategy 2 ─────────────────────────────────────────────────────────────
// openFDA drug/label endpoint searching openfda.imprint
// The imprint field is sparsely populated but works for some brand drugs.
async function queryLabelByImprint(imprint) {
  // Try both the original imprint and a semicolon-joined variant (SPL format)
  const variants = [imprint, imprint.replace(/\s+/g, ';')];

  for (const variant of variants) {
    try {
      const url = `https://api.fda.gov/drug/label.json?search=openfda.imprint:${encodeQ(variant)}&limit=5`;
      const response = await axios.get(url);
      const results = response.data.results;
      if (!results?.length) continue;

      const top = results[0];
      const openfda = top.openfda || {};
      const name =
        openfda.brand_name?.[0] || openfda.generic_name?.[0] || null;
      const dosage =
        openfda.substance_name?.join(', ') || null;

      if (name) return { brand_name: name, active_ingredients: dosage };
    } catch (err) {
      if (err.response?.status !== 404) throw err;
    }
  }
  return null;
}

// ─── Strategy 3 ─────────────────────────────────────────────────────────────
// openFDA NDC endpoint searching the imprint field directly
// Sparsely populated, but worth trying as a last resort before RxNav.
async function queryNdcByImprint(imprint) {
  const variants = [imprint, imprint.replace(/\s+/g, ';')];

  for (const variant of variants) {
    try {
      const url = `https://api.fda.gov/drug/ndc.json?search=imprint:${encodeQ(variant)}&limit=5`;
      const response = await axios.get(url);
      const results = response.data.results?.filter((r) => r.finished);
      if (!results?.length) continue;

      const top = results[0];
      const name = top.brand_name || top.generic_name || null;
      const dosage = top.active_ingredients
        ? top.active_ingredients.map((i) => `${i.name} ${i.strength}`).join(', ')
        : null;

      if (name) return { brand_name: name, active_ingredients: dosage };
    } catch (err) {
      if (err.response?.status !== 404) throw err;
    }
  }
  return null;
}

// ─── Strategy 4 ─────────────────────────────────────────────────────────────
// RxNav RxNorm lookup by drug name, then enrich with RxNorm concept details.
// Falls back to name-only result if detail lookup fails.
async function queryRxNav(drugName, estimatedDosage) {
  const query = estimatedDosage
    ? `${drugName} ${estimatedDosage}`
    : drugName;

  const url = `https://rxnav.nlm.nih.gov/REST/rxcui.json?name=${encodeURIComponent(query)}&searchtype=1`;
  const response = await axios.get(url);
  const ids = response.data.idGroup?.rxnormId;
  if (!ids?.length) return null;

  const rxcui = ids[0];

  try {
    const detailRes = await axios.get(
      `https://rxnav.nlm.nih.gov/REST/rxcui/${rxcui}/allrelated.json`
    );
    const groups = detailRes.data.allRelatedGroup?.conceptGroup || [];

    let brandName = null;
    let strength = null;

    for (const g of groups) {
      if (!g.conceptProperties?.length) continue;
      if (g.tty === 'BN') brandName = g.conceptProperties[0].name;
      if (g.tty === 'SCD') strength = g.conceptProperties[0].name;
    }

    const name = brandName || strength || drugName;
    return { brand_name: name, active_ingredients: strength };
  } catch {
    return { brand_name: drugName, active_ingredients: estimatedDosage || null };
  }
}

// ─── Public API ─────────────────────────────────────────────────────────────

async function lookupDrug(imprint, shape, color, drugName, estimatedDosage) {
  // Strategy 1: openFDA NDC by drug name (most reliable, requires Claude vision output)
  if (drugName) {
    const result = await tryStrategy(
      'Strategy 1 — openFDA NDC by generic_name',
      () => queryNdcByName(drugName, shape)
    );
    if (result) return result;
  }

  // Strategy 2: openFDA label by imprint field
  if (imprint) {
    const result = await tryStrategy(
      'Strategy 2 — openFDA label by imprint',
      () => queryLabelByImprint(imprint)
    );
    if (result) return result;
  }

  // Strategy 3: openFDA NDC by imprint field
  if (imprint) {
    const result = await tryStrategy(
      'Strategy 3 — openFDA NDC by imprint',
      () => queryNdcByImprint(imprint)
    );
    if (result) return result;
  }

  // Strategy 4: RxNav by drug name / dosage
  if (drugName) {
    const result = await tryStrategy(
      'Strategy 4 — RxNav by drug name',
      () => queryRxNav(drugName, estimatedDosage)
    );
    if (result) return result;
  }

  return null;
}

module.exports = { lookupDrug };
