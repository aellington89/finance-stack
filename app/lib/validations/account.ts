import { z } from "zod/v4";
import { isValidIsoDate } from "@/lib/validations/date-range";
import { isEntityId } from "@/lib/validations/id";

export const LIQUIDITY_CLASSES = [
  "liquid",
  "semi_liquid",
  "illiquid",
  "restricted",
] as const;

export type LiquidityClass = (typeof LIQUIDITY_CLASSES)[number];

const PRINCIPAL_MESSAGE = "Original principal must be a positive dollar amount (e.g. 25000 or 7500.50)";
const MATURITY_MESSAGE = "Maturity date must be a valid date in YYYY-MM-DD format";

/**
 * Every field carries an authored message on the *type* check as well as on its
 * constraints (Issue #179). A form field the client omits entirely arrives as
 * `null` from `formData.get()`, and a bare `z.string()` renders that as Zod's
 * own "Invalid input: expected string, received null" — internals, shown
 * verbatim to the user by `buildFieldErrors()`. See docs/input-validation.md.
 */
export const accountFormSchema = z.object({
  accountName: z
    .string("Account name is required")
    .min(1, "Account name is required")
    .max(255, "Account name must be 255 characters or fewer"),
  accountTypeId: z
    .string("Account type is required")
    .min(1, "Account type is required")
    .refine(isEntityId, { message: "Invalid account type" }),
  accountIdentifier: z
    .string("Identifier must be text")
    .max(50, "Identifier must be 50 characters or fewer")
    .optional(),
  openedDate: z
    .string("Date must be in YYYY-MM-DD format")
    .refine(isValidIsoDate, { message: "Date must be in YYYY-MM-DD format", abort: true })
    .optional(),
  closedDate: z
    .string("Date must be in YYYY-MM-DD format")
    .refine(isValidIsoDate, { message: "Date must be in YYYY-MM-DD format", abort: true })
    .optional(),
  initialBalance: z
    .string("Enter a valid dollar amount (e.g. 123.45 or -50.00)")
    .regex(
      /^-?\d{1,13}(\.\d{1,2})?$/,
      "Enter a valid dollar amount (e.g. 123.45 or -50.00)"
    )
    .optional(),
  liquidityClass: z
    .enum(LIQUIDITY_CLASSES, "Invalid liquidity class")
    .nullable()
    .optional(),
  // A loan's fixed terms (Issue #600). The type's category isn't known here, so they're
  // checked for every type, and the actions save them only on a liability.
  // numeric(15,2) with a CHECK above 0, as a credit limit.
  originalPrincipal: z
    .string(PRINCIPAL_MESSAGE)
    .regex(/^\d{1,13}(\.\d{1,2})?$/, PRINCIPAL_MESSAGE)
    .refine((val) => Number(val) > 0, { message: PRINCIPAL_MESSAGE })
    .optional(),
  maturityDate: z
    .string(MATURITY_MESSAGE)
    // abort, here and on the opened date: a date that isn't one gets its own message
    // alone, and isn't compared below.
    .refine(isValidIsoDate, { message: MATURITY_MESSAGE, abort: true })
    .optional(),
}).refine((data) => !data.openedDate || !data.maturityDate || data.maturityDate > data.openedDate, {
  message: "Maturity date must be after the opened date",
  path: ["maturityDate"],
});

export type AccountFormData = z.infer<typeof accountFormSchema>;
