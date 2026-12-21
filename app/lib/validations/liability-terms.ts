import { z } from "zod/v4";
import { isValidIsoDate } from "@/lib/validations/date-range";
import { APR_MESSAGE } from "@/lib/validations/balance-transfer";

/**
 * Validation for a change to a liability account's terms (Issue #597, ADR
 * 0011): the date it took effect, and its APR and credit limit. Each
 * `z.string(...)` carries an authored message (docs/input-validation.md).
 *
 * This checks what the form alone can answer. The account, its type, and the
 * dates a change may take need the database, so the action reads and checks
 * them under the account's lock. The account's id isn't here: the action
 * parses it with parseEntityId().
 *
 * An empty or absent value means "not set from this date" and parses to
 * `null`. Both empty is valid here: whether that's a clearing change or
 * nothing at all depends on the account's earlier changes.
 */

const LIMIT_MESSAGE = "Credit limit must be a positive dollar amount (e.g. 5000 or 7500.50)";

/** `null` for an empty or absent value, else the value. */
const notSet = (val: unknown) => (val === "" || val === undefined ? null : val);

export const liabilityTermsFormSchema = z.object({
  effectiveOn: z
    .string("Effective from is required")
    // abort: an empty date gets this message alone, not the format's too.
    .min(1, { message: "Effective from is required", abort: true })
    .refine(isValidIsoDate, { message: "Effective from must be a valid date in YYYY-MM-DD format" }),
  // numeric(6,3) with a 0–100 CHECK, as a balance transfer's promo APR.
  // Negative values fail the pattern.
  apr: z.preprocess(
    notSet,
    z
      .string(APR_MESSAGE)
      .regex(/^\d{1,3}(\.\d{1,3})?$/, APR_MESSAGE)
      .refine((val) => Number(val) <= 100, { message: APR_MESSAGE })
      .nullable()
  ),
  // numeric(15,2) with a CHECK above 0, as a budget's amount.
  creditLimit: z.preprocess(
    notSet,
    z
      .string(LIMIT_MESSAGE)
      .regex(/^\d{1,13}(\.\d{1,2})?$/, LIMIT_MESSAGE)
      .refine((val) => Number(val) > 0, { message: LIMIT_MESSAGE })
      .nullable()
  ),
});

export type LiabilityTermsFormData = z.infer<typeof liabilityTermsFormSchema>;
