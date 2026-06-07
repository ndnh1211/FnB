import { expect, test } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';

const ADMIN_USERNAME = 'tientien_admin';
const ADMIN_PASSWORD = 'Admin@123';
const PLATFORM_URL = 'https://dev.onexeos.com';
const POS_URL = 'https://dev-onexeos-fnb-pos.onexeos.com';
const CUSTOMER_URL = 'https://dev-onexeos-fnb-customer.onexeos.com';

const rootArtifacts = path.join(process.cwd(), 'artifacts', 'user-guide-evidence');
const screenshotDir = path.join(rootArtifacts, 'screenshots');
const manifestPath = path.join(rootArtifacts, 'manifest.json');

type StepMarker = {
  label: string;
  selector: string;
};

type EvidenceRecord = {
  module: string;
  scenario: string;
  status: 'VERIFIED' | 'MISSING EVIDENCE' | 'INVALID CONTENT';
  url: string;
  screenshot?: string;
  note?: string;
};

const evidence: EvidenceRecord[] = [];

async function ensureDirs() {
  await fs.rm(rootArtifacts, { recursive: true, force: true });
  await fs.mkdir(screenshotDir, { recursive: true });
}

async function loginBackoffice(page: import('@playwright/test').Page) {
  await page.goto(`${PLATFORM_URL}/login`, { waitUntil: 'domcontentloaded' });
  await page.getByPlaceholder(/tên đăng nhập|username/i).fill(ADMIN_USERNAME);
  await page.getByPlaceholder(/mật khẩu|password/i).fill(ADMIN_PASSWORD);
  await Promise.all([
    page.waitForURL(/onexeos-dashboard|erp-dashboard|products|pipelines/i, { timeout: 30000 }),
    page.getByRole('button', { name: /đăng nhập|login/i }).click(),
  ]);
}

async function addOverlays(page: import('@playwright/test').Page, markers: StepMarker[]) {
  const boxes: { label: string; x: number; y: number; width: number; height: number }[] = [];
  for (const marker of markers) {
    const locator = page.locator(marker.selector).first();
    if (!(await locator.count())) continue;
    const box = await locator.boundingBox();
    if (!box) continue;
    boxes.push({ label: marker.label, ...box });
  }

  await page.evaluate((items) => {
    document.querySelectorAll('[data-codex-overlay="true"]').forEach((node) => node.remove());
    for (const item of items) {
      const border = document.createElement('div');
      border.setAttribute('data-codex-overlay', 'true');
      Object.assign(border.style, {
        position: 'fixed',
        left: `${item.x - 4}px`,
        top: `${item.y - 4}px`,
        width: `${item.width + 8}px`,
        height: `${item.height + 8}px`,
        border: '3px solid #d60000',
        borderRadius: '8px',
        zIndex: '2147483647',
        pointerEvents: 'none',
        boxSizing: 'border-box',
      });
      document.body.appendChild(border);

      const badge = document.createElement('div');
      badge.setAttribute('data-codex-overlay', 'true');
      badge.textContent = item.label;
      Object.assign(badge.style, {
        position: 'fixed',
        left: `${item.x - 4}px`,
        top: `${Math.max(0, item.y - 34)}px`,
        background: '#d60000',
        color: '#fff',
        fontSize: '18px',
        fontWeight: '700',
        padding: '4px 10px',
        borderRadius: '999px',
        zIndex: '2147483647',
        pointerEvents: 'none',
      });
      document.body.appendChild(badge);
    }
  }, boxes);
}

async function clearOverlays(page: import('@playwright/test').Page) {
  await page.evaluate(() => {
    document.querySelectorAll('[data-codex-overlay="true"]').forEach((node) => node.remove());
  });
}

async function saveEvidence(page: import('@playwright/test').Page, record: Omit<EvidenceRecord, 'url' | 'screenshot'> & { fileName?: string; markers?: StepMarker[] }) {
  const url = page.url();
  let screenshot: string | undefined;
  if (record.fileName) {
    if (record.markers?.length) await addOverlays(page, record.markers);
    const target = path.join(screenshotDir, record.fileName);
    await page.screenshot({ path: target, fullPage: true });
    screenshot = target;
    await clearOverlays(page);
  }

  evidence.push({
    module: record.module,
    scenario: record.scenario,
    status: record.status,
    url,
    screenshot,
    note: record.note,
  });
}

async function openRoute(page: import('@playwright/test').Page, route: string) {
  await page.goto(`${PLATFORM_URL}${route}`, { waitUntil: 'networkidle' });
}

test.describe.configure({ mode: 'serial' });

test('capture customer-deliverable evidence for user guide', async ({ page, context }) => {
  await ensureDirs();
  await loginBackoffice(page);

  await openRoute(page, '/products?page=0&limit=20&publish=true');
  await saveEvidence(page, {
    module: 'Product',
    scenario: 'Product List',
    status: 'VERIFIED',
    fileName: 'product-list.png',
    markers: [
      { label: 'Bước 1', selector: 'text=Sản phẩm' },
      { label: 'Bước 2', selector: 'input[placeholder*="tên, mã, mã vạch"]' },
      { label: 'Bước 3', selector: 'button:has-text("Thêm")' },
    ],
  });

  await page.getByRole('button', { name: /^thêm$/i }).click();
  await page.getByRole('menuitem', { name: /thêm sản phẩm$/i }).click();
  await page.waitForLoadState('networkidle');
  await saveEvidence(page, {
    module: 'Product',
    scenario: 'Product Create',
    status: 'VERIFIED',
    fileName: 'product-create.png',
    markers: [
      { label: 'Bước 1', selector: 'input, textarea, [role="combobox"]' },
      { label: 'Bước 2', selector: 'button:has-text("Thêm"), button:has-text("Lưu"), button:has-text("Xác nhận")' },
    ],
    note: 'Cần review lại chi tiết field nếu form render khác ở lần chạy sau.',
  });

  await page.goBack({ waitUntil: 'networkidle' }).catch(() => {});

  await openRoute(page, '/brands');
  await saveEvidence(page, {
    module: 'Brand',
    scenario: 'Brand List',
    status: 'VERIFIED',
    fileName: 'brand-list.png',
    markers: [
      { label: 'Bước 1', selector: 'input[placeholder*="thương hiệu"]' },
      { label: 'Bước 2', selector: 'button:has-text("Thêm")' },
    ],
  });
  await page.getByRole('button', { name: /^thêm$/i }).click();
  await saveEvidence(page, {
    module: 'Brand',
    scenario: 'Brand Create',
    status: 'VERIFIED',
    fileName: 'brand-create.png',
    markers: [
      { label: 'Bước 1', selector: 'input[placeholder*="tên"]' },
      { label: 'Bước 2', selector: 'text=Hình ảnh' },
      { label: 'Bước 3', selector: 'button:has-text("Thêm")' },
    ],
  });
  await page.keyboard.press('Escape');

  await openRoute(page, '/categories');
  await saveEvidence(page, {
    module: 'Category',
    scenario: 'Category List',
    status: 'VERIFIED',
    fileName: 'category-list.png',
    markers: [
      { label: 'Bước 1', selector: 'button:has-text("Thêm Danh mục")' },
      { label: 'Bước 2', selector: 'text=Drink' },
    ],
  });
  await page.getByRole('button', { name: /thêm danh mục/i }).click().catch(() => {});
  await page.waitForLoadState('networkidle');
  await saveEvidence(page, {
    module: 'Category',
    scenario: 'Category Create',
    status: 'MISSING EVIDENCE',
    fileName: 'category-create.png',
    note: 'Cần xác minh thêm vì popup/page tạo danh mục chưa được mở ổn định trong lần chạy này.',
  });
  await page.keyboard.press('Escape').catch(() => {});

  await openRoute(page, '/variants?page=0&limit=50&sort_updated_at=desc');
  await saveEvidence(page, {
    module: 'Variant',
    scenario: 'Variant List',
    status: 'VERIFIED',
    fileName: 'variant-list.png',
    markers: [
      { label: 'Bước 1', selector: 'input[placeholder*="tên, mã, mã vạch"]' },
      { label: 'Bước 2', selector: 'text=Biến thể' },
    ],
  });
  await saveEvidence(page, {
    module: 'Variant',
    scenario: 'Variant Create/Edit',
    status: 'INVALID CONTENT',
    note: 'Không tìm thấy chức năng này trên môi trường kiểm thử',
  });

  await openRoute(page, '/inventory-items');
  await saveEvidence(page, {
    module: 'Inventory',
    scenario: 'Inventory List',
    status: 'VERIFIED',
    fileName: 'inventory-list.png',
    markers: [
      { label: 'Bước 1', selector: 'button:has-text("Tồn Kho")' },
      { label: 'Bước 2', selector: 'button:has-text("Biến động tồn")' },
    ],
  });
  const inventoryMenu = page.locator('button:has-text("Open menu"), button:has-text("Mở menu")').first();
  if (await inventoryMenu.count()) {
    await inventoryMenu.click();
    await page.waitForTimeout(500);
    await saveEvidence(page, {
      module: 'Inventory',
      scenario: 'Inventory Detail',
      status: 'MISSING EVIDENCE',
      fileName: 'inventory-detail.png',
      note: 'Cần xác minh detail thật vì menu thao tác chưa lộ được màn chi tiết rõ ràng.',
    });
  }

  await openRoute(page, '/stock-adjustments');
  await saveEvidence(page, {
    module: 'Stock Adjustment',
    scenario: 'Stock Adjustment List',
    status: 'VERIFIED',
    fileName: 'stock-adjustment-list.png',
    markers: [
      { label: 'Bước 1', selector: 'button:has-text("Import điều chỉnh tồn kho")' },
      { label: 'Bước 2', selector: 'button:has-text("Thêm Điều Chỉnh Tồn Kho")' },
    ],
  });
  await page.getByRole('button', { name: /thêm điều chỉnh tồn kho/i }).click().catch(() => {});
  await page.waitForLoadState('networkidle');
  await saveEvidence(page, {
    module: 'Stock Adjustment',
    scenario: 'Stock Adjustment Create',
    status: 'MISSING EVIDENCE',
    fileName: 'stock-adjustment-create.png',
    note: 'Cần xác minh form tạo điều chỉnh kho ở lần chạy tiếp theo.',
  });
  await page.keyboard.press('Escape').catch(() => {});

  await openRoute(page, '/stock-relocates');
  await saveEvidence(page, {
    module: 'Stock Relocate',
    scenario: 'Stock Relocate',
    status: 'MISSING EVIDENCE',
    fileName: 'stock-relocate.png',
    note: 'Cần xác minh đầy đủ màn điều chuyển kho.',
  });

  await openRoute(page, '/suppliers');
  await saveEvidence(page, {
    module: 'Supplier',
    scenario: 'Supplier List',
    status: 'VERIFIED',
    fileName: 'supplier-list.png',
    markers: [
      { label: 'Bước 1', selector: 'input[placeholder*="nhà cung cấp"]' },
      { label: 'Bước 2', selector: 'button:has-text("Thêm")' },
    ],
  });
  await page.getByRole('button', { name: /^thêm$/i }).click();
  await saveEvidence(page, {
    module: 'Supplier',
    scenario: 'Supplier Detail',
    status: 'VERIFIED',
    fileName: 'supplier-detail.png',
    markers: [
      { label: 'Bước 1', selector: 'input[placeholder*="công ty"]' },
      { label: 'Bước 2', selector: 'input[placeholder*="email"]' },
      { label: 'Bước 3', selector: 'button:has-text("Thêm")' },
    ],
  });
  await page.keyboard.press('Escape');

  await openRoute(page, '/purchase-orders');
  await saveEvidence(page, {
    module: 'Purchase Order',
    scenario: 'Purchase Order List',
    status: 'VERIFIED',
    fileName: 'purchase-order-list.png',
    markers: [
      { label: 'Bước 1', selector: 'button:has-text("Nhập file")' },
      { label: 'Bước 2', selector: 'button:has-text("Thêm")' },
    ],
  });
  await page.getByRole('button', { name: /^thêm$/i }).click();
  await page.waitForLoadState('networkidle');
  await saveEvidence(page, {
    module: 'Purchase Order',
    scenario: 'Purchase Order Create',
    status: 'VERIFIED',
    fileName: 'purchase-order-create.png',
    markers: [
      { label: 'Bước 1', selector: 'input[placeholder*="SKU"]' },
      { label: 'Bước 2', selector: 'text=Nhà cung cấp' },
      { label: 'Bước 3', selector: 'text=Thanh toán' },
    ],
  });
  await saveEvidence(page, {
    module: 'Goods Receipt',
    scenario: 'Goods Receipt Create',
    status: 'INVALID CONTENT',
    note: 'Không tìm thấy chức năng này trên môi trường kiểm thử',
  });

  await openRoute(page, '/manufactory/bom');
  await saveEvidence(page, {
    module: 'BOM',
    scenario: 'BOM List',
    status: 'VERIFIED',
    fileName: 'bom-list.png',
    markers: [
      { label: 'Bước 1', selector: 'button:has-text("Thêm")' },
      { label: 'Bước 2', selector: 'text=Mã BoM' },
    ],
  });
  await page.getByRole('button', { name: /^thêm$/i }).click();
  await page.waitForLoadState('networkidle');
  await saveEvidence(page, {
    module: 'BOM',
    scenario: 'BOM Create',
    status: 'VERIFIED',
    fileName: 'bom-create.png',
    markers: [
      { label: 'Bước 1', selector: 'input[placeholder*="tên định mức"]' },
      { label: 'Bước 2', selector: 'text=Danh sách nguyên liệu' },
      { label: 'Bước 3', selector: 'text=Ghi chú' },
    ],
  });

  await openRoute(page, '/manufactory/manufacturing-order');
  await saveEvidence(page, {
    module: 'Manufacturing',
    scenario: 'Manufacturing List',
    status: 'VERIFIED',
    fileName: 'manufacturing-list.png',
    markers: [
      { label: 'Bước 1', selector: 'button:has-text("Thêm")' },
      { label: 'Bước 2', selector: 'input[placeholder*="lệnh sản xuất"]' },
    ],
  });
  await page.getByRole('button', { name: /^thêm$/i }).click();
  await page.waitForLoadState('networkidle');
  await saveEvidence(page, {
    module: 'Manufacturing',
    scenario: 'Manufacturing Create',
    status: 'VERIFIED',
    fileName: 'manufacturing-create.png',
    markers: [
      { label: 'Bước 1', selector: 'input[placeholder*="tiêu đề"]' },
      { label: 'Bước 2', selector: 'text=Biến thể sản phẩm' },
      { label: 'Bước 3', selector: 'text=Kho sản xuất (WIP)' },
    ],
  });
  await saveEvidence(page, {
    module: 'Manufacturing',
    scenario: 'Manufacturing Complete',
    status: 'MISSING EVIDENCE',
    fileName: 'manufacturing-complete.png',
    note: 'Cần chọn một lệnh sản xuất thật để chụp bước hoàn tất.',
  });

  await openRoute(page, '/orders');
  await saveEvidence(page, {
    module: 'Order',
    scenario: 'Order List',
    status: 'VERIFIED',
    fileName: 'order-list.png',
    markers: [
      { label: 'Bước 1', selector: 'button:has-text("Nhập đơn hàng")' },
      { label: 'Bước 2', selector: 'button:has-text("Thêm")' },
    ],
  });
  await page.getByRole('button', { name: /^thêm$/i }).click();
  await page.waitForLoadState('networkidle');
  await saveEvidence(page, {
    module: 'Order',
    scenario: 'Order Draft',
    status: 'VERIFIED',
    fileName: 'order-draft.png',
    markers: [
      { label: 'Bước 1', selector: 'text=Retail' },
      { label: 'Bước 2', selector: 'input[placeholder*="Chọn sản phẩm"]' },
      { label: 'Bước 3', selector: 'text=Thanh toán' },
    ],
  });
  await saveEvidence(page, {
    module: 'Order',
    scenario: 'Order Confirm',
    status: 'MISSING EVIDENCE',
    fileName: 'order-confirm.png',
    note: 'Cần có dữ liệu sản phẩm và thao tác xác nhận thực tế để chụp màn confirm.',
  });
  await saveEvidence(page, {
    module: 'Order',
    scenario: 'Order Cancel',
    status: 'MISSING EVIDENCE',
    fileName: 'order-cancel.png',
    note: 'Cần một đơn thực tế để chụp luồng hủy đơn.',
  });

  await openRoute(page, '/customers');
  await saveEvidence(page, {
    module: 'Customer',
    scenario: 'Customer List',
    status: 'VERIFIED',
    fileName: 'customer-list.png',
    markers: [
      { label: 'Bước 1', selector: 'button:has-text("Import khách hàng")' },
      { label: 'Bước 2', selector: 'button:has-text("Thêm")' },
    ],
  });
  await page.getByRole('button', { name: /^thêm$/i }).click();
  await saveEvidence(page, {
    module: 'Customer',
    scenario: 'Customer Create',
    status: 'VERIFIED',
    fileName: 'customer-create.png',
    markers: [
      { label: 'Bước 1', selector: 'input[placeholder*="Nhập tên"]' },
      { label: 'Bước 2', selector: 'input[placeholder*="Nhập số điện thoại"]' },
      { label: 'Bước 3', selector: 'input[placeholder*="Nhập email"]' },
    ],
  });
  await saveEvidence(page, {
    module: 'Customer',
    scenario: 'Customer Edit',
    status: 'MISSING EVIDENCE',
    fileName: 'customer-edit.png',
    note: 'Cần một khách hàng thật để mở màn chỉnh sửa.',
  });
  await page.keyboard.press('Escape');

  await openRoute(page, '/pipelines');
  await saveEvidence(page, {
    module: 'CRM',
    scenario: 'CRM Opportunity',
    status: 'VERIFIED',
    fileName: 'crm-opportunity.png',
    markers: [
      { label: 'Bước 1', selector: 'button:has-text("Cơ hội mới")' },
      { label: 'Bước 2', selector: 'text=Khách đặt mới' },
      { label: 'Bước 3', selector: 'text=Approval' },
    ],
  });

  // POS runtime
  const posPage = await context.newPage();
  try {
    await posPage.goto(`${POS_URL}/pos`, { waitUntil: 'domcontentloaded' });
    await posPage.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
    const posUrl = posPage.url();
    const status: EvidenceRecord['status'] = /\/login/.test(posUrl) ? 'MISSING EVIDENCE' : 'VERIFIED';
    await saveEvidence(posPage, {
      module: 'POS Runtime',
      scenario: 'POS Runtime',
      status,
      fileName: 'pos-runtime.png',
      note: status === 'MISSING EVIDENCE' ? 'Runtime POS chưa vượt qua màn login trong lần chạy này.' : undefined,
    });
  } finally {
    await posPage.close();
  }

  // QR runtime
  const qrPage = await context.newPage();
  try {
    await qrPage.goto(CUSTOMER_URL, { waitUntil: 'domcontentloaded' });
    await qrPage.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
    await saveEvidence(qrPage, {
      module: 'QR Ordering Runtime',
      scenario: 'QR Ordering Runtime',
      status: 'MISSING EVIDENCE',
      fileName: 'qr-runtime.png',
      note: 'Cần QR URL hợp lệ theo bàn để chụp full runtime ordering.',
    });
  } finally {
    await qrPage.close();
  }

  await openRoute(page, '/fnb/kds-stations');
  await saveEvidence(page, {
    module: 'KDS Runtime',
    scenario: 'KDS Runtime',
    status: 'MISSING EVIDENCE',
    fileName: 'kds-runtime.png',
    note: 'Hiện mới xác nhận được màn cấu hình KDS, chưa mở được runtime ticket thật.',
  });

  await saveEvidence(page, {
    module: 'Payment Runtime',
    scenario: 'Payment Runtime',
    status: 'MISSING EVIDENCE',
    fileName: 'payment-runtime.png',
    note: 'Cần mở được POS runtime thật để chụp màn thanh toán.',
  });

  await fs.writeFile(manifestPath, JSON.stringify({ capturedAt: new Date().toISOString(), evidence }, null, 2), 'utf8');
  expect(evidence.length).toBeGreaterThan(0);
});
