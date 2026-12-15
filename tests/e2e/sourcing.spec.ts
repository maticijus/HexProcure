import { test, expect } from "@playwright/test";
import { apiPost, dbQuery, login } from "./helpers";

const stamp = Date.now();
const SUPPLIERS = [`Beta Supplies ${stamp}`, `Gamma Trading ${stamp}`];
const ACME = "Acme Office GmbH";

const QUOTES: { supplier: string; laptop: string; dock: string }[] = [
  { supplier: ACME, laptop: "900.00", dock: "50.00" },
  { supplier: SUPPLIERS[0], laptop: "850.00", dock: "60.00" },
  { supplier: SUPPLIERS[1], laptop: "880.00", dock: "45.00" },
];

test("source three quotes, compare, award and land on the draft requisition", async ({ browser }) => {
  test.setTimeout(180_000);

  const ada = await browser.newPage();
  await login(ada, "admin@hexprocure.dev");
  for (const name of SUPPLIERS) {
    const res = await apiPost(ada, "/api/v1/suppliers", { name, email: `${name.split(" ")[0].toLowerCase()}-${stamp}@sup.test` });
    expect(res.status()).toBe(201);
  }
  await ada.close();

  const rita = await browser.newPage();
  await login(rita, "rita@hexprocure.dev");
  await expect(rita.getByRole("link", { name: "Sourcing" })).toBeVisible();
  await rita.goto("/sourcing/new");
  await rita.getByLabel("Title").fill(`Workstations ${stamp}`);
  await rita.getByLabel("Cost center").selectOption({ label: "IT" });
  await rita.getByLabel("Item").first().fill("Laptop");
  await rita.getByLabel("Quantity", { exact: true }).first().fill("2");
  await rita.getByRole("button", { name: "Add line" }).click();
  await rita.getByLabel("Item").nth(1).fill("Dock");
  await rita.getByLabel("Quantity", { exact: true }).nth(1).fill("3");
  for (const name of [ACME, ...SUPPLIERS]) await rita.getByLabel(name).check();
  await rita.getByRole("button", { name: "Create RFQ" }).click();
  await rita.waitForURL(/\/sourcing\/[0-9a-f-]{36}$/);
  const rfqId = rita.url().split("/").pop()!;
  await expect(rita.getByTestId("status")).toHaveText("DRAFT");
  await expect(rita.getByRole("button", { name: "Send to suppliers" })).toHaveCount(0);
  await rita.close();

  const max = await browser.newPage();
  await login(max, "max@hexprocure.dev");
  await max.goto(`/sourcing/${rfqId}`);
  await max.getByRole("button", { name: "Send to suppliers" }).click();
  await expect(max.getByTestId("status")).toHaveText("SENT");
  await expect(max.getByRole("status")).toContainText("Emailed 0 of 3");

  for (const q of QUOTES) {
    await max.getByRole("combobox", { name: "Supplier" }).selectOption({ label: q.supplier });
    await max.getByLabel(/Unit price for Laptop/).fill(q.laptop);
    await max.getByLabel(/Unit price for Dock/).fill(q.dock);
    await max.getByRole("button", { name: "Save quote" }).click();
    await expect(max.getByTestId(`total-${q.supplier}`)).not.toHaveText("-");
  }

  const table = max.getByTestId("comparison");
  await expect(max.getByTestId(`total-${ACME}`)).toContainText("1,950.00");
  await expect(max.getByTestId(`total-${SUPPLIERS[0]}`)).toContainText("1,880.00");
  await expect(max.getByTestId(`total-${SUPPLIERS[1]}`)).toContainText("1,895.00");
  await expect(max.getByTestId(`total-${SUPPLIERS[0]}`)).toContainText("Lowest total");
  await expect(max.getByTestId(`total-${ACME}`)).not.toContainText("Lowest total");
  await expect(table.getByText(/^✓ Lowest$/)).toHaveCount(2);

  await max.getByRole("button", { name: `Award to ${SUPPLIERS[0]}` }).click();
  await max.waitForURL(/\/requisitions\/[0-9a-f-]{36}$/);
  const requisitionId = max.url().split("/").pop()!;
  await expect(max.getByTestId("status")).toHaveText("DRAFT");
  await expect(max.getByRole("cell", { name: "Laptop" })).toBeVisible();
  await expect(max.getByRole("cell", { name: "€850.00" })).toBeVisible();
  await expect(max.getByRole("cell", { name: "€60.00" })).toBeVisible();
  await expect(max.getByText(SUPPLIERS[0]).first()).toBeVisible();
  await expect(max.getByRole("link", { name: /^From RFQ-\d+/ })).toBeVisible();

  await max.goto(`/sourcing/${rfqId}`);
  await expect(max.getByTestId("status")).toHaveText("AWARDED");
  await max.getByRole("link", { name: "View the draft requisition" }).click();
  await max.waitForURL(`**/requisitions/${requisitionId}`);

  const supplierRow = await dbQuery<{ id: string }>("SELECT id FROM suppliers WHERE name = $1", [SUPPLIERS[0]]);
  await max.goto(`/suppliers/${supplierRow.rows[0].id}`);
  await expect(max.getByRole("link", { name: /^RFQ-\d+/ })).toBeVisible();
  await expect(max.getByText("✓ Awarded")).toBeVisible();
  await max.goto("/sourcing");
  await expect(max.getByRole("link", { name: /^RFQ-\d+/ }).first()).toBeVisible();
  await max.close();
});

test("awarding an expired quote asks for confirmation with the expiry date", async ({ browser }) => {
  const max = await browser.newPage();
  await login(max, "max@hexprocure.dev");
  const options = await max.request.get("/api/v1/meta/options").then((r) => r.json());
  const created = await apiPost(max, "/api/v1/rfqs", {
    title: `Expiry ${stamp}`,
    costCenterId: options.costCenters[0].id,
    lines: [{ description: "Stapler", quantity: 1 }],
    supplierIds: [options.suppliers[0].id],
  });
  const { id } = await created.json();
  await apiPost(max, `/api/v1/rfqs/${id}/send`);
  const detail = await max.request.get(`/api/v1/rfqs/${id}`).then((r) => r.json());
  await apiPost(max, `/api/v1/rfqs/${id}/quotes`, {
    supplierId: options.suppliers[0].id,
    validUntil: "2020-01-01",
    prices: [{ rfqLineId: detail.lines[0].id, unitPriceMinor: 1200 }],
  });

  await max.goto(`/sourcing/${id}`);
  await max.getByRole("button", { name: /^Award to / }).click();
  await expect(max.getByText(/expired on 1 Jan 2020/).first()).toBeVisible();
  await max.getByRole("button", { name: /^Confirm award to / }).click();
  await max.waitForURL(/\/requisitions\/[0-9a-f-]{36}$/);
  await expect(max.getByTestId("status")).toHaveText("DRAFT");
  await max.close();
});
