import { describe, expect, it } from "vitest";
import { forgotPasswordSchema } from "@/lib/validations/auth/forgot-password";
import { loginSchema } from "@/lib/validations/auth/login";
import { resetPasswordSchema } from "@/lib/validations/auth/reset-password";
import {
  firstStepSchema,
  secondStepSchema,
} from "@/lib/validations/auth/signup";
import { verifyOtpSchema } from "@/lib/validations/auth/verify-otp";

const STRONG = "Str0ng!pass";

describe("loginSchema", () => {
  it("accepts an email or a staff username", () => {
    expect(
      loginSchema.safeParse({ emailOrPhone: "a@b.bt", password: "x" }).success,
    ).toBe(true);
    expect(
      loginSchema.safeParse({ emailOrPhone: "test_waiter", password: "x" })
        .success,
    ).toBe(true);
  });

  it("rejects empty fields", () => {
    const result = loginSchema.safeParse({ emailOrPhone: "", password: "" });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((i) => i.path[0])).toEqual([
      "emailOrPhone",
      "password",
    ]);
  });
});

describe("verifyOtpSchema", () => {
  it("accepts exactly six digits", () => {
    expect(verifyOtpSchema.safeParse({ otp: "123456" }).success).toBe(true);
  });

  it.each(["12345", "1234567", "12345a", ""])("rejects %j", (otp) => {
    expect(verifyOtpSchema.safeParse({ otp }).success).toBe(false);
  });
});

describe("forgotPasswordSchema", () => {
  it("validates email format", () => {
    expect(forgotPasswordSchema.safeParse({ email: "a@b.bt" }).success).toBe(
      true,
    );
    expect(forgotPasswordSchema.safeParse({ email: "nope" }).success).toBe(
      false,
    );
  });
});

describe("resetPasswordSchema", () => {
  it("accepts a strong matching password", () => {
    expect(
      resetPasswordSchema.safeParse({
        newPassword: STRONG,
        confirmPassword: STRONG,
      }).success,
    ).toBe(true);
  });

  it("flags mismatched confirmation on confirmPassword", () => {
    const result = resetPasswordSchema.safeParse({
      newPassword: STRONG,
      confirmPassword: "different",
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].path).toEqual(["confirmPassword"]);
  });

  it.each(["short1!", "nouppercase1!", "NOLOWERCASE1!", "NoNumber!", "NoSpecial1"])(
    "rejects weak password %j",
    (pw) => {
      expect(
        resetPasswordSchema.safeParse({ newPassword: pw, confirmPassword: pw })
          .success,
      ).toBe(false);
    },
  );
});

describe("signup schemas", () => {
  const base = {
    businessName: "Test Cafe",
    email: "owner@test.bt",
    phoneNumber: "17123456",
    password: STRONG,
    confirmPassword: STRONG,
  };

  it("accepts valid first step", () => {
    expect(firstStepSchema.safeParse(base).success).toBe(true);
  });

  it("rejects invalid email and password mismatch", () => {
    expect(
      firstStepSchema.safeParse({ ...base, email: "bad" }).success,
    ).toBe(false);
    const mismatch = firstStepSchema.safeParse({
      ...base,
      confirmPassword: "Other1!pass",
    });
    expect(mismatch.success).toBe(false);
    expect(mismatch.error?.issues[0].path).toEqual(["confirmPassword"]);
  });

  it("validates the license file type and size", () => {
    expect(
      secondStepSchema.safeParse({
        licenseFile: { type: "application/pdf", size: 1024 },
      }).success,
    ).toBe(true);
    expect(
      secondStepSchema.safeParse({
        licenseFile: { type: "image/gif", size: 1024 },
      }).success,
    ).toBe(false);
    expect(
      secondStepSchema.safeParse({
        licenseFile: { type: "image/png", size: 6 * 1024 * 1024 },
      }).success,
    ).toBe(false);
    expect(secondStepSchema.safeParse({ licenseFile: null }).success).toBe(
      false,
    );
  });
});
