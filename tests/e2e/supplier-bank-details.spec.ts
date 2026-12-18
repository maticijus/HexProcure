import { test, expect } from "@playwright/test";
import { login, dbQuery } from "./helpers";
import { testIban } from "../../src/lib/testing/iban";

const IBAN = testIban("DE", "000000000000000001");
const OTHER = testIban("DE", "000000000000000002");

test("FINANCE enters an IBAN, a second ADMIN confirms it, a change makes it unconfirmed again", async ({ browser }) => {
  const supplierId = (await dbQuery<{ id: string }>("SELECT id FROM suppliers WHERE name = 'Acme Office GmbH'")).rows[0].id;
  await dbQuery("DELETE FROM supplier_bank_details WHERE supplier_id = $1", [supplierId]);
  const url = `/admin/suppliers?edit=${supplierId}`;

  const fiona = await browser.newPage();
  await login(fiona, "fiona@hexprocure.dev");
  await fiona.goto(url);
  await fiona.getByLabel("IBAN").fill(IBAN);
  await fiona.getByRole("button", { name: "Save bank details" }).click();
  await expect(fiona.getByTestId("bank-status")).toHaveText("Unconfirmed");
  await expect(fiona.getByRole("button", { name: "Confirm bank details" })).toHaveCount(0);

  const ada = await browser.newPage();
  await login(ada, "admin@hexprocure.dev");
  await ada.goto(url);
  await expect(ada.getByTestId("bank-status")).toHaveText("Unconfirmed");
  await ada.getByRole("button", { name: "Confirm bank details" }).click();
  await expect(ada.getByTestId("bank-status")).toHaveText("Confirmed");

  await fiona.reload();
  await expect(fiona.getByTestId("bank-status")).toHaveText("Confirmed");
  await fiona.getByLabel("IBAN").fill(OTHER);
  await fiona.getByRole("button", { name: "Save bank details" }).click();
  await expect(fiona.getByTestId("bank-status")).toHaveText("Unconfirmed");
});
