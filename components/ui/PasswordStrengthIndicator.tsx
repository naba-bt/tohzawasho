import React from "react";

interface PasswordRequirement {
  label: string;
  test: (password: string) => boolean;
  met: boolean;
}

interface PasswordStrengthIndicatorProps {
  password: string;
  className?: string;
}

export const PasswordStrengthIndicator: React.FC<
  PasswordStrengthIndicatorProps
> = ({ password, className = "" }) => {
  const requirements: PasswordRequirement[] = [
    {
      label: "At least 8 characters",
      test: (pwd) => pwd.length >= 8,
      met: password.length >= 8,
    },
    {
      label: "One uppercase letter",
      test: (pwd) => /[A-Z]/.test(pwd),
      met: /[A-Z]/.test(password),
    },
    {
      label: "One lowercase letter",
      test: (pwd) => /[a-z]/.test(pwd),
      met: /[a-z]/.test(password),
    },
    {
      label: "One number",
      test: (pwd) => /\d/.test(pwd),
      met: /\d/.test(password),
    },
    {
      label: "One special character",
      test: (pwd) => /[!@#$%^&*(),.?":{}|<>]/.test(pwd),
      met: /[!@#$%^&*(),.?":{}|<>]/.test(password),
    },
  ];

  const metRequirements = requirements.filter((req) => req.met).length;
  const totalRequirements = requirements.length;
  const strengthPercentage = (metRequirements / totalRequirements) * 100;

  const getStrengthColor = () => {
    if (strengthPercentage < 40) return "bg-red-600";
    if (strengthPercentage < 80) return "bg-amber-600";
    return "bg-green-700";
  };

  const getStrengthText = () => {
    if (strengthPercentage < 40) return "Weak";
    if (strengthPercentage < 80) return "Medium";
    return "Strong";
  };

  const getStrengthTextColor = () => {
    if (strengthPercentage < 40) return "text-red-700";
    if (strengthPercentage < 80) return "text-amber-800";
    return "text-green-800";
  };

  // Don't show the indicator if no password is entered
  if (!password) return null;

  return (
    <div className={`-mt-2 ${className}`}>
      {/* Password Strength Bar Only */}
      <div>
        <div role="status" className="mb-2 flex items-center justify-between">
          <span className="text-sm text-serve">Password strength</span>
          <span className={`text-sm font-medium ${getStrengthTextColor()}`}>
            {getStrengthText()}
          </span>
        </div>
        <div className="h-1.5 w-full rounded-full bg-copper-100">
          <div
            className={`h-1.5 rounded-full transition-all duration-300 ${getStrengthColor()}`}
            style={{ width: `${strengthPercentage}%` }}
          />
        </div>
      </div>
    </div>
  );
};

export default PasswordStrengthIndicator;
