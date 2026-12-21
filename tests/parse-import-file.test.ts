import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";

import {
  addReadmeSheet,
  addSheet,
  createWorkbook,
  writeWorkbookBuffer,
} from "@/lib/export/workbook";
import { parseCodeQuantitySpreadsheet } from "@/lib/parse-import-file";

function toArrayBuffer(buffer: Buffer): ArrayBuffer {
  return buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength,
  ) as ArrayBuffer;
}

describe("parseCodeQuantitySpreadsheet", () => {
  it("reads the Restock sheet of the template, not the README sheet before it", async () => {
    // Same layout as lib/export/restock-template.ts.
    const workbook = createWorkbook();
    addReadmeSheet(workbook, [
      ["Purpose", "Fill quantity for each product row"],
      ["Generated", new Date().toISOString()],
      ["Product lines", "3"],
    ]);
    addSheet(
      workbook,
      "Restock",
      ["code", "product_code", "product_name", "size", "color", "category", "quantity"],
      [
        { code: "SHIRT-M-BLK", product_code: "SHIRT", product_name: "Shirt", size: "M", color: "Black", category: "Male", quantity: 5 },
        { code: "SHIRT-L-BLK", product_code: "SHIRT", product_name: "Shirt", size: "L", color: "Black", category: "Male", quantity: "" },
        { code: "SHIRT-XL-BLK", product_code: "SHIRT", product_name: "Shirt", size: "XL", color: "Black", category: "Male", quantity: 2 },
      ],
    );

    const lines = await parseCodeQuantitySpreadsheet(
      toArrayBuffer(writeWorkbookBuffer(workbook)),
    );

    expect(lines).toEqual([
      { code: "SHIRT-M-BLK", quantity: 5 },
      { code: "SHIRT-XL-BLK", quantity: 2 },
    ]);
  });

  it("reads a plain sheet without headers as code, quantity", async () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.aoa_to_sheet([
        ["SHIRT-M-BLK", 4],
        ["SHIRT-L-BLK", 0],
      ]),
      "Sheet1",
    );
    const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;

    const lines = await parseCodeQuantitySpreadsheet(toArrayBuffer(buffer));

    expect(lines).toEqual([{ code: "SHIRT-M-BLK", quantity: 4 }]);
  });

  it("never reads the README sheet as stock lines", async () => {
    const workbook = createWorkbook();
    addReadmeSheet(workbook, [["Product lines", "12"]]);

    const lines = await parseCodeQuantitySpreadsheet(
      toArrayBuffer(writeWorkbookBuffer(workbook)),
    );

    expect(lines).toEqual([]);
  });
});
