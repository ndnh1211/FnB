import fs from "node:fs/promises";
import path from "node:path";

const API = "https://platform-apis.onexeos.com";
const USERNAME = "FNB_10";
const PASSWORD = "Admin@123";
const WORKDIR = process.cwd();
const DATASET_PATH = path.join(WORKDIR, "artifacts", "fnb10-source", "dataset.json");
const REPORT_DIR = path.join(WORKDIR, "artifacts", "fnb10-bom-audit");
const REPORT_PATH = path.join(REPORT_DIR, "bom-audit-report.json");

async function apiRequest(method, url, token, body) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {}
  return { ok: response.ok, status: response.status, json, text };
}

async function login() {
  const result = await apiRequest("POST", `${API}/auth/login`, null, {
    username: USERNAME,
    password: PASSWORD,
  });
  if (!result.ok) {
    throw new Error(`Login failed: ${result.status} ${result.text}`);
  }
  return result.json.AccessToken;
}

function withToken(pathname, token) {
  return `${API}${pathname}${pathname.includes("?") ? "&" : "?"}access_token=${token}`;
}

function normalizeCode(code) {
  return String(code || "").trim().toUpperCase();
}

function roundQty(value) {
  return Number(Number(value || 0).toFixed(3));
}

function compareLineSets(expected, actual) {
  const missingComponents = [];
  const extraComponents = [];
  const quantityMismatches = [];
  const actualByCode = new Map(actual.map((line) => [normalizeCode(line.component_code), line]));
  const expectedByCode = new Map(expected.map((line) => [normalizeCode(line.component_code), line]));

  for (const line of expected) {
    const key = normalizeCode(line.component_code);
    const actualLine = actualByCode.get(key);
    if (!actualLine) {
      missingComponents.push({
        component_code: line.component_code,
        component_name: line.component_name,
        expected_quantity: roundQty(line.quantity),
        actual_quantity: null,
      });
      continue;
    }
    if (Math.abs(roundQty(actualLine.quantity) - roundQty(line.quantity)) > 0.001) {
      quantityMismatches.push({
        component_code: line.component_code,
        component_name: line.component_name,
        expected_quantity: roundQty(line.quantity),
        actual_quantity: roundQty(actualLine.quantity),
      });
    }
  }

  for (const line of actual) {
    const key = normalizeCode(line.component_code);
    if (!expectedByCode.has(key)) {
      extraComponents.push({
        component_code: line.component_code,
        component_name: line.component_name,
        actual_quantity: roundQty(line.quantity),
      });
    }
  }

  return {
    missingComponents,
    extraComponents,
    quantityMismatches,
  };
}

async function listProducts(token) {
  const result = await apiRequest(
    "GET",
    withToken("/product/products?page=0&limit=200&sort_updated_at=desc", token),
    token,
  );
  if (!result.ok) throw new Error(`Product list failed: ${result.status} ${result.text}`);
  return result.json.items;
}

async function listBoms(token) {
  const result = await apiRequest(
    "GET",
    withToken("/manufacturing/boms?page=0&limit=200", token),
    token,
  );
  if (!result.ok) throw new Error(`BOM list failed: ${result.status} ${result.text}`);
  return result.json.items;
}

async function getBomDetail(token, bomId) {
  const result = await apiRequest(
    "GET",
    withToken(`/manufacturing/boms/${bomId}`, token),
    token,
  );
  if (!result.ok) throw new Error(`BOM detail failed for ${bomId}: ${result.status} ${result.text}`);
  return result.json.data;
}

async function createBom(token, variantId, code, name, lines) {
  const payload = {
    bom_name: `${code} - ${name}`,
    variant_id: variantId,
    uom: "Portion",
    lines,
  };
  return apiRequest("POST", withToken("/manufacturing/boms", token), token, payload);
}

async function activateBom(token, bomId) {
  return apiRequest("POST", withToken(`/manufacturing/boms/${bomId}/activate`, token), token, {});
}

async function deactivateBom(token, bomId) {
  return apiRequest("POST", withToken(`/manufacturing/boms/${bomId}/deactivate`, token), token, {});
}

async function main() {
  await fs.mkdir(REPORT_DIR, { recursive: true });

  const dataset = JSON.parse(await fs.readFile(DATASET_PATH, "utf8"));
  const token = await login();
  const [products, bomHeaders] = await Promise.all([listProducts(token), listBoms(token)]);

  const productBySku = new Map(products.map((item) => [normalizeCode(item.sku), item]));
  const variantById = new Map();
  for (const product of products) {
    for (const variant of product.variants || []) {
      variantById.set(variant.id, { sku: product.sku, name: product.name, product, variant });
    }
  }

  const bomDetailsById = new Map();
  for (const bom of bomHeaders) {
    const detail = await getBomDetail(token, bom.id);
    bomDetailsById.set(bom.id, detail);
  }

  const activeBomsByVariantId = new Map();
  for (const bom of bomHeaders.filter((item) => item.status === "ACTIVE")) {
    const bucket = activeBomsByVariantId.get(bom.variant_id) || [];
    bucket.push({ header: bom, detail: bomDetailsById.get(bom.id) });
    activeBomsByVariantId.set(bom.variant_id, bucket);
  }

  const expectedBoms = [];
  for (const [code, lines] of Object.entries(dataset.btp_boms || {})) {
    expectedBoms.push({ code, lines, type: "BTP" });
  }
  for (const [code, lines] of Object.entries(dataset.product_boms || {})) {
    if (code.startsWith("AL")) continue;
    expectedBoms.push({ code, lines, type: "SP" });
  }

  const report = {
    workbook: dataset.workbook,
    auditedAt: new Date().toISOString(),
    summary: {
      totalExpectedBoms: expectedBoms.length,
      exactMatches: 0,
      mismatched: 0,
      corrected: 0,
      failedCorrections: 0,
      missingParents: 0,
      missingComponentRecords: 0,
    },
    mismatches: [],
    corrections: [],
    exactMatches: [],
  };

  for (const expectedBom of expectedBoms) {
    const parent = productBySku.get(normalizeCode(expectedBom.code));
    if (!parent?.variants?.[0]) {
      report.summary.missingParents += 1;
      report.mismatches.push({
        code: expectedBom.code,
        type: expectedBom.type,
        issue: "Missing parent product/variant",
      });
      continue;
    }

    const missingComponentRecords = [];
    const expectedLines = [];
    for (const line of expectedBom.lines) {
      const component = productBySku.get(normalizeCode(line.component_code));
      if (!component?.variants?.[0]) {
        missingComponentRecords.push({
          component_code: line.component_code,
          component_name: line.component_name,
        });
      } else {
        expectedLines.push({
          component_code: line.component_code,
          component_name: line.component_name,
          component_variant_id: component.variants[0].id,
          quantity: Number(line.quantity),
          uom: line.uom,
        });
      }
    }

    if (missingComponentRecords.length) {
      report.summary.missingComponentRecords += missingComponentRecords.length;
      report.mismatches.push({
        code: expectedBom.code,
        type: expectedBom.type,
        issue: "Missing component product records",
        missingComponentRecords,
      });
      continue;
    }

    const activeCandidates = (activeBomsByVariantId.get(parent.variants[0].id) || []).sort(
      (a, b) => Number(b.detail?.bom_header?.version || 0) - Number(a.detail?.bom_header?.version || 0),
    );
    const activeBomHeader = activeCandidates[0]?.header;
    const actualLines = [];
    let actualBomId = null;

    if (activeBomHeader?.id) {
      const detail = bomDetailsById.get(activeBomHeader.id);
      actualBomId = detail.bom_header.id;
      for (const line of detail.bom_lines || []) {
        const component = variantById.get(line.component_variant_id);
        actualLines.push({
          component_code: component?.sku || line.component_variant_id,
          component_name: component?.name || line.component_variant_id,
          quantity: Number(line.quantity),
          uom: line.uom,
        });
      }
    }

    const comparison = compareLineSets(expectedLines, actualLines);
    const isExactMatch =
      comparison.missingComponents.length === 0 &&
      comparison.extraComponents.length === 0 &&
      comparison.quantityMismatches.length === 0;

    if (isExactMatch) {
      for (const obsolete of activeCandidates.slice(1)) {
        await deactivateBom(token, obsolete.header.id);
      }
      report.summary.exactMatches += 1;
      report.exactMatches.push({
        code: expectedBom.code,
        type: expectedBom.type,
        bom_id: actualBomId,
      });
      continue;
    }

    report.summary.mismatched += 1;
    const mismatchEntry = {
      code: expectedBom.code,
      type: expectedBom.type,
      active_bom_id: actualBomId,
      missingComponents: comparison.missingComponents,
      extraComponents: comparison.extraComponents,
      quantityMismatches: comparison.quantityMismatches,
    };
    report.mismatches.push(mismatchEntry);

    const createPayloadLines = expectedLines.map((line) => ({
      component_variant_id: line.component_variant_id,
      quantity: line.quantity,
      scrap_rate: 0,
      require_full: false,
      uom: line.uom,
    }));

    const createResult = await createBom(token, parent.variants[0].id, expectedBom.code, parent.name, createPayloadLines);
    if (!createResult.ok) {
      report.summary.failedCorrections += 1;
      report.corrections.push({
        code: expectedBom.code,
        status: "failed",
        reason: `${createResult.status} ${createResult.text}`,
      });
      continue;
    }

    const newBomId = createResult.json?.data?.bom_header?.id || createResult.json?.data?.id;
    if (!newBomId) {
      report.summary.failedCorrections += 1;
      report.corrections.push({
        code: expectedBom.code,
        status: "failed",
        reason: "BOM created but id missing from response",
      });
      continue;
    }

    const activateResult = await activateBom(token, newBomId);
    if (!activateResult.ok) {
      report.summary.failedCorrections += 1;
      report.corrections.push({
        code: expectedBom.code,
        status: "failed",
        reason: `Activate failed: ${activateResult.status} ${activateResult.text}`,
        bom_id: newBomId,
      });
      continue;
    }

    const verifiedDetail = await getBomDetail(token, newBomId);
    const verifiedLines = (verifiedDetail.bom_lines || []).map((line) => {
      const component = variantById.get(line.component_variant_id);
      return {
        component_code: component?.sku || line.component_variant_id,
        component_name: component?.name || line.component_variant_id,
        quantity: Number(line.quantity),
        uom: line.uom,
      };
    });
    const verifiedComparison = compareLineSets(expectedLines, verifiedLines);
    const verifiedExactMatch =
      verifiedComparison.missingComponents.length === 0 &&
      verifiedComparison.extraComponents.length === 0 &&
      verifiedComparison.quantityMismatches.length === 0;

    if (verifiedExactMatch) {
      for (const obsolete of activeCandidates) {
        if (obsolete.header.id !== newBomId) {
          await deactivateBom(token, obsolete.header.id);
        }
      }
      report.summary.corrected += 1;
      report.corrections.push({
        code: expectedBom.code,
        status: "corrected",
        previous_bom_id: actualBomId,
        new_bom_id: newBomId,
      });
    } else {
      report.summary.failedCorrections += 1;
      report.corrections.push({
        code: expectedBom.code,
        status: "verification_failed",
        previous_bom_id: actualBomId,
        new_bom_id: newBomId,
        missingComponents: verifiedComparison.missingComponents,
        extraComponents: verifiedComparison.extraComponents,
        quantityMismatches: verifiedComparison.quantityMismatches,
      });
    }
  }

  await fs.writeFile(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
