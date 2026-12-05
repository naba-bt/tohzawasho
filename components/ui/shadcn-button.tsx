import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition duration-150 active:translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ring-offset-background disabled:pointer-events-none disabled:shadow-none [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          "bg-primary-strong text-white shadow-sm hover:bg-copper-800 disabled:bg-gray-100 disabled:text-gray-500",
        destructive:
          "bg-destructive text-destructive-foreground shadow-sm hover:bg-red-700 disabled:bg-gray-100 disabled:text-gray-500",
        outline:
          "border border-input bg-background shadow-sm hover:bg-accent hover:text-accent-foreground disabled:bg-gray-50 disabled:text-gray-400",
        secondary:
          "bg-secondary text-secondary-foreground shadow-sm hover:bg-secondary/80 disabled:bg-gray-100 disabled:text-gray-500",
        ghost: "hover:bg-accent hover:text-accent-foreground disabled:text-gray-400",
        link: "text-primary-ink underline-offset-4 hover:underline disabled:text-gray-400",
      },
      size: {
        // 44px on a phone and on any touch screen (a tablet in a waiter's hand), 36px on a desktop with a mouse: the same
        // height as the inputs, on every page (page headers too).
        default: "h-11 px-4 py-0 md:h-9 coarse:h-11",
        // Small, but still 44px tall on a touch screen. A call site that sets its own height needs its own `coarse:` class.
        sm: "px-3 py-2 text-sm coarse:min-h-11",
        lg: "px-8 py-4",
        icon: "h-11 w-11 md:h-9 md:w-9 coarse:h-11 coarse:w-11",
        // The waiter's main buttons (the payment dialog): 44px at every width, and the label may wrap onto a second
        // line (the button grows) instead of running past the edges.
        touch: "min-h-11 whitespace-normal px-4 py-2 text-center",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    );
  }
);
Button.displayName = "Button";

export { Button, buttonVariants };
