import type { AppConfig, CatalogEntry, ProductKind, ProductSeed, RunContextOrder } from "../types.js";

interface RequestResult<T> {
  ok: boolean;
  status: number;
  json: T | null;
  text: string;
}

export interface OnexCategory {
  id: string;
  name: string;
  slug: string;
  kind?: string;
}

export interface OnexVariant {
  id: string;
  sku: string;
  unit?: { id?: string; name?: string } | null;
}

export interface OnexProduct {
  id: string;
  name: string;
  sku: string;
  publish: boolean;
  product_type: ProductKind | string;
  category?: { id?: string; name?: string } | null;
  variants?: OnexVariant[];
}

export interface OnexSupplier {
  id: string;
  name: string;
}

export interface OnexBom {
  id: string;
  variant_id: string;
  status: string;
  bom_name: string;
}

export class OnexApiClient {
  private token: string | null = null;
  private readonly apiBase = "https://platform-apis.onexeos.com";

  constructor(private readonly config: AppConfig) {}

  private withToken(pathname: string): string {
    if (!this.token) throw new Error("API token is not available");
    return `${this.apiBase}${pathname}${pathname.includes("?") ? "&" : "?"}access_token=${this.token}`;
  }

  private async request<T>(method: string, url: string, body?: unknown): Promise<RequestResult<T>> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    const response = await fetch(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    let json: T | null = null;
    try {
      json = text ? (JSON.parse(text) as T) : null;
    } catch {}
    return { ok: response.ok, status: response.status, json, text };
  }

  private ensureToken(): void {
    if (!this.token) throw new Error("Call login() before using the API client");
  }

  async login(): Promise<void> {
    const result = await this.request<{ AccessToken: string }>("POST", `${this.apiBase}/auth/login`, {
      username: this.config.username,
      password: this.config.password,
    });
    if (!result.ok || !result.json?.AccessToken) {
      throw new Error(`API login failed: ${result.status} ${result.text}`);
    }
    this.token = result.json.AccessToken;
  }

  async getCatalog(): Promise<Map<string, CatalogEntry>> {
    const products = await this.listProducts();
    return new Map(
      products
        .filter((item) => item.sku && item.name)
        .map((item) => [item.sku.trim().toUpperCase(), { sku: item.sku, name: item.name }]),
    );
  }

  async listOrders(): Promise<Array<{ id: string; number: string; status: string; payment_status: string; total: number }>> {
    const result = await this.request<{ items: Array<{ id: string; number: string; status: string; payment_status: string; total: number }> }>(
      "GET",
      this.withToken("/order/orders?page=0&limit=200&sort_updated_at=desc"),
    );
    if (!result.ok || !result.json) {
      throw new Error(`Order list failed: ${result.status} ${result.text}`);
    }
    return result.json.items ?? [];
  }

  async getOrder(orderId: string): Promise<any> {
    const result = await this.request<any>("GET", this.withToken(`/order/orders/${orderId}`));
    if (!result.ok || !result.json) {
      throw new Error(`Order fetch failed: ${result.status} ${result.text}`);
    }
    return result.json;
  }

  async listCategories(): Promise<OnexCategory[]> {
    this.ensureToken();
    const result = await this.request<{ items: OnexCategory[] }>(
      "GET",
      this.withToken("/product/categories?page=0&limit=1000&include_children=true&hierarchical=true"),
    );
    if (!result.ok || !result.json) {
      throw new Error(`Category list failed: ${result.status} ${result.text}`);
    }
    return result.json.items ?? [];
  }

  async createCategory(name: string, kind = "FOOD"): Promise<OnexCategory> {
    this.ensureToken();
    const payload = {
      name,
      parent_category_id: "",
      image: null,
      description: null,
      kind,
      locale_data: { en: { name, image: null } },
    };
    const result = await this.request<OnexCategory>("POST", this.withToken("/product/categories"), payload);
    if (!result.ok || !result.json) {
      throw new Error(`Category create failed for ${name}: ${result.status} ${result.text}`);
    }
    return result.json;
  }

  async listProducts(): Promise<OnexProduct[]> {
    this.ensureToken();
    const result = await this.request<{ items: OnexProduct[] }>(
      "GET",
      this.withToken("/product/products?page=0&limit=500&sort_updated_at=desc"),
    );
    if (!result.ok || !result.json) {
      throw new Error(`Product list failed: ${result.status} ${result.text}`);
    }
    return result.json.items ?? [];
  }

  async createProduct(seed: ProductSeed, categoryId: string): Promise<OnexProduct> {
    this.ensureToken();
    const payload = {
      name: seed.name,
      sku: seed.sku,
      tags: null,
      description: "",
      shortDescription: "",
      brand: null,
      category: { id: categoryId, name: "" },
      images: [],
      options: [{ name: "Default", values: ["Product"] }],
      prices: [],
      variants: [],
      measurements: {
        weight_value: 0,
        weight_unit: "g",
        height_value: 0,
        height_unit: "cm",
        width_value: 0,
        width_unit: "cm",
        length_value: 0,
        length_unit: "cm",
      },
      tracking_mode: "SKU_ONLY",
      product_type: seed.kind,
      costing_method: "WAC",
      gl_account_code: null,
      publish: seed.kind === "FINISHED_GOOD",
      locale_data: {
        vi: {
          name: seed.name,
          description: "",
          shortDescription: "",
          images: [],
          options: [{ name: "Default", values: ["Product"] }],
        },
      },
      is_pre_order: false,
      is_batch_order: false,
      min_quantity: 1,
      max_quantity: 999,
    };

    const result = await this.request<OnexProduct>("POST", this.withToken("/product/products"), payload);
    if (!result.ok || !result.json) {
      throw new Error(`Product create failed for ${seed.code}: ${result.status} ${result.text}`);
    }
    return result.json;
  }

  async listSuppliers(): Promise<OnexSupplier[]> {
    this.ensureToken();
    const result = await this.request<{ items: OnexSupplier[] }>(
      "GET",
      this.withToken("/actor/suppliers?limit=200&page=0&sort_updated_at=desc"),
    );
    if (!result.ok || !result.json) {
      throw new Error(`Supplier list failed: ${result.status} ${result.text}`);
    }
    return result.json.items ?? [];
  }

  async createSupplier(name: string): Promise<OnexSupplier> {
    this.ensureToken();
    const payload = {
      name,
      email: "fnb-supplier@example.com",
      phone: "",
      note: "",
      country: "VN",
      province: "",
      district: "",
      ward: "",
      address: "",
      zip_code: "",
      contact_name: "",
      contact_phone: "",
      contact_email: "",
      tax_code: "",
      website: "",
      payment_term: 0,
      active: true,
    };
    const result = await this.request<OnexSupplier>("POST", this.withToken("/actor/suppliers"), payload);
    if (!result.ok || !result.json) {
      throw new Error(`Supplier create failed for ${name}: ${result.status} ${result.text}`);
    }
    return result.json;
  }

  async listBoms(): Promise<OnexBom[]> {
    this.ensureToken();
    const result = await this.request<{ items: OnexBom[] }>(
      "GET",
      this.withToken("/manufacturing/boms?page=0&limit=500"),
    );
    if (!result.ok || !result.json) {
      throw new Error(`BOM list failed: ${result.status} ${result.text}`);
    }
    return result.json.items ?? [];
  }

  async createBom(variantId: string, bomName: string, uom: string, lines: Array<{
    component_variant_id: string;
    quantity: number;
    scrap_rate: number;
    require_full: boolean;
    uom: string;
  }>): Promise<any> {
    this.ensureToken();
    const payload = { bom_name: bomName, variant_id: variantId, uom, lines };
    const result = await this.request<any>("POST", this.withToken("/manufacturing/boms"), payload);
    if (!result.ok || !result.json) {
      throw new Error(`BOM create failed for ${bomName}: ${result.status} ${result.text}`);
    }
    return result.json;
  }

  async activateBom(bomId: string): Promise<void> {
    this.ensureToken();
    const result = await this.request<any>("POST", this.withToken(`/manufacturing/boms/${bomId}/activate`), {});
    if (!result.ok) {
      throw new Error(`BOM activate failed for ${bomId}: ${result.status} ${result.text}`);
    }
  }

  async saveRunContextOrders(orders: RunContextOrder[]): Promise<RunContextOrder[]> {
    return orders;
  }
}
