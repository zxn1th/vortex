import { expect, test } from "@playwright/test";

test("command center loads the engineering workspace", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /Command center/ })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Engineering objective" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Execution engine · staged patches, snapshot apply, rollback" })).toBeVisible();
});

test("operating modes are selectable", async ({ page }) => {
  await page.goto("/");
  const debugMode = page.getByRole("button", { name: "Debug" });
  await debugMode.click();
  await expect(debugMode).toHaveAttribute("aria-pressed", "true");
});

test("an operator can open and close a browser session", async ({ page, request }) => {
  const credential = process.env.VORTEX_E2E_OPERATOR_TOKEN;
  test.skip(!credential, "Provide the disposable server's VORTEX_E2E_OPERATOR_TOKEN.");
  expect((await request.get("/api/v1/overview")).status()).toBe(401);
  await page.goto("/");
  await page.getByLabel("Operator token").fill(credential!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expect(page.getByText("AEGIS LINKED")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  expect((await page.request.get("/api/v1/overview")).status()).toBe(401);
});

test("the approval button submits the revision shown after reload", async ({ page }) => {
  const credential = process.env.VORTEX_E2E_OPERATOR_TOKEN;
  const fixturePath = process.env.VORTEX_E2E_PATCH_FIXTURE;
  test.skip(!credential || !fixturePath, "Provide an operator token and a disposable patch fixture.");

  await page.goto("/");
  await page.getByLabel("Operator token").fill(credential!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("AEGIS LINKED")).toBeVisible();

  const headers = { Authorization: `Bearer ${credential}` };
  const runResponse = await page.request.post("/api/v1/aegis/delegate", { headers, data: {
    objective: "Review the exact browser fixture patch", mode: "AUDIT", autonomy_level: "ASSISTED",
  } });
  expect(runResponse.status()).toBe(201);
  const { run } = await runResponse.json();
  const staged = await page.request.post("/api/v1/execution/stage", { headers, data: {
    run_id: run.id,
    patches: [{ filePath: fixturePath, operation: "create", replaceBlock: "Browser review fixture\n", rationale: "Exercise exact revision review in the browser" }],
  } });
  expect(staged.status()).toBe(200);
  const { revision } = await staged.json();
  await page.reload();
  await expect(page.getByText("+ Browser review fixture", { exact: true })).toBeVisible();

  page.once("dialog", (dialog) => void dialog.accept());
  const [approval] = await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/api/v1/aegis/approve")),
    page.getByRole("button", { name: /Approve patches/i }).click(),
  ]);
  expect(approval.status()).toBe(200);
  expect(approval.request().postDataJSON()).toEqual({
    run_id: run.id, approved: true, revision_id: revision.id, revision_digest: revision.digest,
  });
});
