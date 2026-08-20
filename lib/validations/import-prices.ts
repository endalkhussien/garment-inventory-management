import { z } from "zod";

export const importPriceLineSchema = z.object({
  code: z.string().trim().min(1, "Code is required"),
  buyingPrice: z
    .number({ error: "Enter a valid buying price" })
    .min(0)
    .optional()
    .nullable(),
  sellingPrice: z
    .number({ error: "Enter a valid selling price" })
    .min(0)
    .optional()
    .nullable(),
});

export const importPricesSchema = z.object({
  lines: z
    .array(importPriceLineSchema)
    .min(1, "Add at least one price line")
    .superRefine((lines, ctx) => {
      const hasAny = lines.some(
        (l) =>
          (l.buyingPrice != null && l.buyingPrice >= 0) ||
          (l.sellingPrice != null && l.sellingPrice >= 0),
      );
      if (!hasAny) {
        ctx.addIssue({
          code: "custom",
          message: "Each line needs a buying and/or selling price.",
        });
      }
    }),
});

export type ImportPriceLineInput = z.infer<typeof importPriceLineSchema>;
export type ImportPricesInput = z.infer<typeof importPricesSchema>;
