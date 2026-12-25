import { GoogleSignupLink } from "@/components/auth/GoogleSignupLink";
import { useState } from "react";
import { motion } from "framer-motion";
import Link from "next/link";
import * as z from "zod";
import { firstStepSchema } from "@/lib/validations/auth/signup";
import { authLinkClass, submitClass } from "@/components/auth/auth-styles";
import FormContainer from "@/components/auth/FormContainer";
import InputField from "@/components/ui/InputField";
import { Button } from "@/components/ui/shadcn-button";
import PasswordStrengthIndicator from "@/components/ui/PasswordStrengthIndicator";
import type { SignupFormData } from "@/lib/validations/auth/signup";

interface FirstStepSignupProps {
  formData: SignupFormData;
  handleChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  handleNext: () => void;
  direction: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  slideVariants: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  slideTransition: any;
}

export default function FirstStepSignup({
  formData,
  handleChange,
  handleNext,
  direction,
  slideVariants,
  slideTransition,
}: FirstStepSignupProps) {
  const [errors, setErrors] = useState<Record<string, string>>({});

  const validateForm = () => {
    try {
      // Only validate the fields in step 1
      const { businessName, email, phoneNumber, password, confirmPassword } =
        formData;
      const step1Data = {
        businessName,
        email,
        phoneNumber,
        password,
        confirmPassword,
      };
      firstStepSchema.parse(step1Data);
      setErrors({});
      return true;
    } catch (error) {
      if (error instanceof z.ZodError) {
        const newErrors: Record<string, string> = {};
        const passwordErrors: string[] = [];

        error.errors.forEach((err) => {
          if (err.path) {
            const fieldName = err.path[0].toString();
            if (fieldName === "password") {
              passwordErrors.push(err.message);
            } else {
              newErrors[fieldName] = err.message;
            }
          }
        });

        // One problem at a time, under the field. The whole list is in the field's hint.
        if (passwordErrors.length > 0) newErrors.password = passwordErrors[0];

        setErrors(newErrors);
      }
      return false;
    }
  };

  // A field that is being corrected loses its message; Next checks everything again.
  const change = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name } = e.target;
    setErrors((old) => ({ ...old, [name]: "" }));
    handleChange(e);
  };

  const handleNextWithValidation = () => {
    if (validateForm()) {
      handleNext();
    }
  };

  return (
    <motion.div
      key="step1"
      custom={direction}
      variants={slideVariants}
      initial="enter"
      animate="center"
      exit="exit"
      transition={slideTransition}
      className="w-full"
    >
      <FormContainer title="Register your restaurant" subtitle="Joenpa Lekso! Step 1 of 2: your details.">
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            handleNextWithValidation();
          }}
        >
          <InputField
            type="text"
            label="Business name"
            name="businessName"
            autoComplete="organization"
            value={formData.businessName}
            onChange={change}
            error={errors.businessName}
          />
          <InputField
            type="email"
            label="Email"
            name="email"
            autoComplete="email"
            value={formData.email}
            onChange={change}
            error={errors.email}
          />
          <InputField
            type="text"
            label="Phone number"
            name="phoneNumber"
            autoComplete="tel"
            inputMode="tel"
            value={formData.phoneNumber}
            onChange={change}
            error={errors.phoneNumber}
          />
          <InputField
            type="password"
            label="Password"
            name="password"
            autoComplete="new-password"
            hint="At least 8 characters, with a capital letter, a small letter, a number and a symbol."
            value={formData.password}
            onChange={change}
            error={errors.password}
          />
          <PasswordStrengthIndicator password={formData.password} className="mb-5" />
          <InputField
            type="password"
            label="Confirm password"
            name="confirmPassword"
            autoComplete="new-password"
            value={formData.confirmPassword}
            onChange={change}
            error={errors.confirmPassword}
          />
          <Button type="submit" className={submitClass}>
            Next: business licence
          </Button>
        </form>
        <GoogleSignupLink />
        <p className="mt-8 border-t border-copper-200 pt-6 text-[0.9375rem] text-serve">
          Already have an account?{" "}
          <Link href="/login" className={authLinkClass}>
            Sign in
          </Link>
        </p>
      </FormContainer>
    </motion.div>
  );
}
