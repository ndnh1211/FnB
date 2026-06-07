# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: order-seeder.spec.ts >> seed orders and validate pnl
- Location: tests\order-seeder.spec.ts:37:1

# Error details

```
Test timeout of 1800000ms exceeded.
```

```
Error: locator.click: Test timeout of 1800000ms exceeded.
Call log:
  - waiting for getByRole('button', { name: 'Xác nhận đơn' }).last()

```

# Page snapshot

```yaml
- generic [active] [ref=e1]:
  - generic [ref=e2]:
    - complementary [ref=e3]:
      - generic [ref=e4]:
        - img [ref=e5]
        - generic [ref=e8]: F&B POS
        - button "collapse sidebar" [ref=e9] [cursor=pointer]:
          - img [ref=e10]
      - navigation [ref=e12]:
        - link "POS" [ref=e13] [cursor=pointer]:
          - /url: /pos
          - img [ref=e14]
          - generic [ref=e17]: POS
        - link "Bàn" [ref=e18] [cursor=pointer]:
          - /url: /tables
          - img [ref=e19]
          - generic [ref=e24]: Bàn
        - link "Đơn hàng" [ref=e25] [cursor=pointer]:
          - /url: /orders
          - img [ref=e26]
          - generic [ref=e29]: Đơn hàng
        - link "Bếp" [ref=e30] [cursor=pointer]:
          - /url: /kds
          - img [ref=e31]
          - generic [ref=e33]: Bếp
        - link "Khách hàng" [ref=e34] [cursor=pointer]:
          - /url: /customers
          - img [ref=e35]
          - generic [ref=e40]: Khách hàng
        - link "Đặt bàn" [ref=e41] [cursor=pointer]:
          - /url: /reservations
          - img [ref=e42]
          - generic [ref=e44]: Đặt bàn
        - link "Báo cáo" [ref=e45] [cursor=pointer]:
          - /url: /reports/shift
          - img [ref=e46]
          - generic [ref=e48]: Báo cáo
        - link "Cài đặt" [ref=e49] [cursor=pointer]:
          - /url: /settings
          - img [ref=e50]
          - generic [ref=e53]: Cài đặt
      - generic [ref=e54]:
        - button "Tải lại trang" [ref=e55] [cursor=pointer]:
          - img [ref=e56]
          - generic [ref=e61]: Tải lại trang
        - button "Thông báo" [ref=e62] [cursor=pointer]:
          - img [ref=e64]
          - generic [ref=e68]: Thông báo
        - button "Đăng xuất" [ref=e69] [cursor=pointer]:
          - img [ref=e70]
          - generic [ref=e73]: Đăng xuất
    - main [ref=e75]:
      - generic [ref=e76]:
        - img [ref=e77]
        - paragraph [ref=e80]: Không tìm thấy đơn hàng
        - link "Lịch sử đơn" [ref=e81] [cursor=pointer]:
          - /url: /orders
          - button "Lịch sử đơn" [ref=e82]:
            - img [ref=e83]
            - text: Lịch sử đơn
  - region "Notifications alt+T"
  - alert [ref=e85]
```

# Test source

```ts
  1  | import type { Page } from "@playwright/test";
  2  | 
  3  | export class CartPage {
  4  |   constructor(private readonly page: Page) {}
  5  | 
  6  |   async applyDiscount(discount: number): Promise<void> {
  7  |     if (!discount) return;
  8  |     await this.page.getByText(/Thêm giảm đơn hàng/i).click({ force: true });
  9  |     await this.page.waitForTimeout(500);
  10 |     await this.page.getByText(/^đ$/i).click({ force: true }).catch(() => {});
  11 |     await this.page.waitForTimeout(200);
  12 |     const inputs = this.page.locator("input");
  13 |     const target = inputs.nth((await inputs.count()) - 1);
  14 |     await target.click({ force: true });
  15 |     await this.page.keyboard.press("Control+A");
  16 |     await this.page.keyboard.press("Backspace");
  17 |     await this.page.keyboard.type(String(discount));
  18 |     await this.page.waitForTimeout(200);
  19 |     await this.page.getByText(/^Lưu$/).last().click({ force: true });
  20 |     await this.page.waitForTimeout(800);
  21 |   }
  22 | 
  23 |   async saveDraft(): Promise<void> {
  24 |     await this.page.getByText(/Lưu vào đơn/i).last().click({ force: true });
  25 |     await this.page.waitForTimeout(2500);
  26 |   }
  27 | 
  28 |   async confirmAndSendKitchen(): Promise<void> {
> 29 |     await this.page.getByRole("button", { name: "Xác nhận đơn" }).last().click({ force: true });
     |                                                                          ^ Error: locator.click: Test timeout of 1800000ms exceeded.
  30 |     await this.page.waitForTimeout(1000);
  31 |     await this.page.getByRole("button", { name: "Xác nhận" }).last().click({ force: true });
  32 |     await this.page.waitForTimeout(2500);
  33 |     await this.page.getByRole("button", { name: /Gửi bếp/i }).last().click({ force: true });
  34 |     await this.page.waitForTimeout(1000);
  35 |     await this.page.getByRole("button", { name: "Xác nhận" }).last().click({ force: true });
  36 |     await this.page.waitForTimeout(3000);
  37 |   }
  38 | }
  39 | 
```