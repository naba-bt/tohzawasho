import { ReactNode } from "react";

interface FormContainerProps {
  title: string;
  subtitle: ReactNode;
  children: ReactNode;
}

export default function FormContainer({
  title,
  subtitle,
  children,
}: FormContainerProps) {
  return (
    <div className="w-full">
      <div className="mb-6">
        <h1 className="text-balance text-[1.75rem] font-medium leading-[1.15] tracking-[-0.035em] text-serve-strong sm:text-[2rem]">
          {title}
        </h1>
        <p className="mt-2 text-balance leading-relaxed text-serve">{subtitle}</p>
      </div>
      {children}
    </div>
  );
}
