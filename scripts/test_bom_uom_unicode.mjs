const API = "https://platform-apis.onexeos.com";
const USERNAME = "FNB_10";
const PASSWORD = "Admin@123";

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
  return { ok: response.ok, status: response.status, text, json };
}

function withToken(pathname, token) {
  return `${API}${pathname}${pathname.includes("?") ? "&" : "?"}access_token=${token}`;
}

async function main() {
  const login = await apiRequest("POST", `${API}/auth/login`, null, {
    username: USERNAME,
    password: PASSWORD,
  });
  const token = login.json.AccessToken;
  const oldBomId = "2ebca789-97e3-4874-b565-11c83dc28ed1";
  const detail = await apiRequest("GET", withToken(`/manufacturing/boms/${oldBomId}`, token), token);
  const payload = {
    bom_name: `${detail.json.data.bom_header.sku} - ${detail.json.data.bom_header.variant_name}`,
    variant_id: detail.json.data.bom_header.variant_id,
    uom: "Phần",
    lines: detail.json.data.bom_lines.map((line) => ({
      component_variant_id: line.component_variant_id,
      quantity: Number(line.quantity),
      scrap_rate: Number(line.scrap_rate || 0),
      require_full: Boolean(line.require_full),
      uom: "Gr",
    })),
  };
  const create = await apiRequest("POST", withToken("/manufacturing/boms", token), token, payload);
  console.log(create.text);
  const newId = create.json?.data?.bom_header?.id || create.json?.data?.id;
  await apiRequest("POST", withToken(`/manufacturing/boms/${newId}/activate`, token), token, {});
  console.log(newId);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
