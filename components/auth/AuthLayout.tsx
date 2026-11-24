import Image from "next/image";
import Link from "next/link";
import { ReactNode } from "react";
import { ArrowLeft } from "lucide-react";

interface AuthLayoutProps {
  children: ReactNode;
}

export default function AuthLayout({ children }: AuthLayoutProps) {
  return (
    <div className="min-h-screen w-full relative flex flex-col lg:flex-row">
      {/* Background/Image Section */}
      <div className="h-[40vh] md:h-[45vh] w-full relative lg:h-screen lg:w-1/2 xl:w-3/5">
        <Image
          src="/auth-bg-img.svg"
          alt="Auth Header"
          fill
          className="object-cover"
          sizes="(max-width: 1024px) 100vw, 50vw"
          priority
        />
        {/* Back to Home — overlaid on hero image */}
        <Link
          href="/"
          className="absolute top-4 left-4 z-10 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-primary-strong text-white text-sm font-medium hover:bg-copper-800 transition-colors shadow-md"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Home
        </Link>
      </div>

      {/* Form Section */}
      <div className="absolute w-full top-[35vh] md:top-[40vh] bottom-0 flex flex-col items-center bg-white lg:bg-transparent lg:static lg:w-1/2 xl:w-2/5 lg:h-screen lg:flex lg:items-center lg:justify-center">
        <div className="w-full flex justify-center lg:block">
          <div className="w-full max-w-[480px] md:max-w-[540px] lg:max-w-[500px] xl:max-w-[550px] bg-white shadow-md rounded-t-3xl md:rounded-3xl px-6 sm:px-8 md:px-10 py-8 lg:py-4 lg:bg-transparent lg:shadow-none lg:rounded-none">
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}
