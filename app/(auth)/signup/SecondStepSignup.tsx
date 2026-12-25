import { useState } from "react";
import { motion } from "framer-motion";
import * as z from "zod";
import { secondStepSchema } from "@/lib/validations/auth/signup";
import type { SignupFormData } from "@/lib/validations/auth/signup";
import { submitClass } from "@/components/auth/auth-styles";
import FormContainer from "@/components/auth/FormContainer";
import { Button } from "@/components/ui/shadcn-button";
import FileField from "@/components/ui/FileField";

interface SecondStepSignupProps {
  formData: SignupFormData;
  handleChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  handleBack: () => void;
  handleSubmit: () => void;
  /** The registration is on its way: the buttons wait. */
  pending: boolean;
  direction: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  slideVariants: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  slideTransition: any;
}

export default function SecondStepSignup({
  formData,
  handleChange,
  handleBack,
  handleSubmit,
  pending,
  direction,
  slideVariants,
  slideTransition,
}: SecondStepSignupProps) {
  const [error, setError] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      setSelectedFile(e.target.files[0]);
    }
    handleChange(e);
  };

  const removeFile = () => {
    setSelectedFile(null);
    // Reset the file input - with proper type casting
    const fileInputs = document.querySelectorAll('input[type="file"]');
    fileInputs.forEach((element) => {
      const input = element as HTMLInputElement;
      input.value = "";
    });

    // Update the formData
    const event = {
      target: {
        name: "licenseFile",
        value: null,
        type: "file",
        files: null,
      },
    } as unknown as React.ChangeEvent<HTMLInputElement>;

    handleChange(event);
  };

  const validateAndSubmit = async () => {
    try {
      // Validate the file upload
      await secondStepSchema.parseAsync({
        licenseFile: formData.licenseFile,
      });

      await handleSubmit();
    } catch (err) {
      if (err instanceof z.ZodError) {
        const errorMessage = err.errors[0]?.message || "Invalid file";
        setError(errorMessage);
      } else {
        setError("Failed to submit form. Please try again.");
      }
    }
  };

  return (
    <motion.div
      key="step2"
      custom={direction}
      variants={slideVariants}
      initial="enter"
      animate="center"
      exit="exit"
      transition={slideTransition}
      className="w-full"
    >
      <FormContainer
        title="Add your business licence"
        subtitle="Step 2 of 2: we check it before we open your account."
      >
        <FileField
          label="Business licence"
          name="licenseFile"
          file={selectedFile}
          onChange={handleFileChange}
          onRemove={removeFile}
          hint="A photo or a PDF"
          error={error}
        />
        <Button onClick={validateAndSubmit} disabled={pending} className={submitClass}>
          {pending ? "Sending your registration..." : "Send registration"}
        </Button>
        <Button variant="ghost" onClick={handleBack} disabled={pending} className={`${submitClass} mt-3`}>
          Back to your details
        </Button>
      </FormContainer>
    </motion.div>
  );
}
