import { uploadFile } from "@stackforge/sdk/pages";
import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { tellSick } from "./tell-sick.action.ts";
import { addCertificate } from "./add-certificate.action.ts";
import { openCertificate } from "../queries/open-certificate.query.ts";
import { payrollMonth } from "../queries/payroll-month.query.ts";

test("only the person and HR open a certificate", async () => {
  const { app, as } = await company();
  const { id } = await as.tom.run(tellSick, { from: "2027-01-04", to: "2027-01-05" });
  const file = new Blob(["%PDF-1.7"], { type: "application/pdf" });
  const send = { id, size: file.size, contentType: "application/pdf" } as const;
  await expect(as.lea.run(addCertificate, send)).rejects.toMatchObject({ code: "FORBIDDEN" });
  const upload = await as.tom.run(addCertificate, send);
  await uploadFile(upload, file, { fetch: app.fetch });
  for (const who of ["tom", "julie"] as const) {
    const { url } = await as[who].run(openCertificate, { id });
    expect(await (await app.fetch(url)).text()).toBe("%PDF-1.7");
  }
  await expect(as.lea.run(openCertificate, { id })).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect((await as.julie.run(payrollMonth, { month: "2027-01" })).checks).toEqual([]);
});
