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
      <div className="mb-8">
        <h1 className="text-balance text-3xl font-bold leading-[1.15] tracking-[-0.03em] text-serve-strong sm:text-4xl">
          {title}
        </h1>
        <p className="mt-3 text-pretty leading-relaxed text-serve">{subtitle}</p>
      </div>
      {children}
    </div>
  );
}
