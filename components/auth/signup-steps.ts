import { firstStepSchema, secondStepSchema, type SignupFormData } from "@/lib/validations/auth/signup";

export type FieldErrors = Partial<Record<keyof SignupFormData, string>>;

const details = firstStepSchema.innerType();

/** The checks behind each step of the sign-up forms. They are the rules the whole form always had, asked a few at a time. */
const CHECKS = {
  restaurant: details.pick({ businessName: true, phoneNumber: true }),
  google: details.pick({ email: true }),
  // The whole first part, for its rule that the two passwords are the same. The restaurant is right by then.
  account: firstStepSchema,
  licence: secondStepSchema,
};

/** The first problem of each field, or nothing when the step is right. */
export function stepErrors(step: keyof typeof CHECKS, data: Partial<SignupFormData>): FieldErrors {
  const result = CHECKS[step].safeParse(data);
  if (result.success) return {};
  const errors: FieldErrors = {};
  for (const issue of result.error.issues) {
    const field = issue.path[0] as keyof SignupFormData;
    errors[field] ??= issue.message;
  }
  return errors;
}
