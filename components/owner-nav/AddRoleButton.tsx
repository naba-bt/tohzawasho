"use client";

import { useState, useTransition } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { Plus } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/shadcn-button";
import FloatingLabelInput from "@/components/floating-label-input";
import { createWaiter } from "@/lib/actions/employee/actions";
import { StaffRole } from "@/lib/types/employee";
import toast from "react-hot-toast";

const schema = z
  .object({
    role: z.enum(["waiter", "kitchen", "bar"], {
      required_error: "Please select a role",
    }),
    username: z
      .string()
      .min(3, "Username must be at least 3 characters")
      .max(30, "Username must be at most 30 characters")
      .regex(/^[a-z0-9_]+$/i, "Only letters, numbers, and underscores allowed"),
    password: z.string().min(8, "Password must be at least 8 characters"),
    confirmPassword: z.string().min(1, "Please confirm password"),
  })
  .refine((d) => d.password === d.confirmPassword, {
    message: "Passwords do not match",
    path: ["confirmPassword"],
  });

type FormData = z.infer<typeof schema>;

const ROLE_OPTIONS: { value: StaffRole; label: string; description: string }[] =
  [
    {
      value: "waiter",
      label: "Waiter",
      description: "Takes and manages customer orders",
    },
    {
      value: "kitchen",
      label: "Kitchen",
      description: "Views and prepares orders",
    },
    {
      value: "bar",
      label: "Bar",
      description: "Views the drinks orders",
    },
  ];

interface AddRoleButtonProps {
  onCreated?: () => void;
  /** The roles that can be chosen. The server decides which (the bar role can be switched off). */
  roles?: StaffRole[];
}

export function AddRoleButton({
  onCreated,
  roles = ["waiter", "kitchen"],
}: AddRoleButtonProps) {
  const [open, setOpen] = useState(false);
  const [isPending, startTransition] = useTransition();

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    reset,
    formState: { errors },
  } = useForm<FormData>({
    resolver: zodResolver(schema),
    defaultValues: { role: "waiter" },
  });

  const selectedRole = watch("role");
  const usernameValue = watch("username");
  const passwordValue = watch("password");
  const confirmPasswordValue = watch("confirmPassword");

  const onSubmit = (data: FormData) => {
    startTransition(async () => {
      const result = await createWaiter({
        username: data.username,
        password: data.password,
        role: data.role as StaffRole,
      });

      if (result.success) {
        toast.success(
          `@${data.username} added as ${data.role === "kitchen" ? "Kitchen staff" : data.role === "bar" ? "Bar staff" : "Waiter"}`,
        );
        reset();
        setOpen(false);
        onCreated?.();
      } else {
        toast.error(result.error ?? "Failed to create account");
      }
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) reset();
      }}
    >
      <DialogTrigger asChild>
        <Button variant="default">
          <Plus className="h-4 w-4 mr-2" />
          Add Staff
        </Button>
      </DialogTrigger>

      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Add Staff Account</DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4 pt-2">
          {/* Role selector */}
          <div className="space-y-2">
            <p className="text-sm font-medium">Role</p>
            <div className="grid grid-cols-2 gap-2">
              {ROLE_OPTIONS.filter((opt) => roles.includes(opt.value)).map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setValue("role", opt.value)}
                  className={`rounded-lg border-2 p-3 text-left transition-colors ${
                    selectedRole === opt.value
                      ? "border-primary bg-primary/5"
                      : "border-muted hover:border-muted-foreground/30"
                  }`}
                >
                  <p className="font-semibold text-sm">{opt.label}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {opt.description}
                  </p>
                </button>
              ))}
            </div>
            {errors.role && (
              <p className="text-xs text-destructive">{errors.role.message}</p>
            )}
          </div>

          {/* Username */}
          <FloatingLabelInput
            label="Username"
            value={usernameValue}
            error={errors.username?.message}
            {...register("username")}
          />
          <p className="text-xs text-muted-foreground -mt-3">
            Letters, numbers, underscores only (e.g.{" "}
            <code className="text-xs">john_waiter</code>). Used to log in.
          </p>

          {/* Password */}
          <FloatingLabelInput
            label="Password"
            type="password"
            value={passwordValue}
            error={errors.password?.message}
            {...register("password")}
          />

          {/* Confirm password */}
          <FloatingLabelInput
            label="Confirm Password"
            type="password"
            value={confirmPasswordValue}
            error={errors.confirmPassword?.message}
            {...register("confirmPassword")}
          />

          <div className="flex gap-3 pt-2">
            <Button
              type="button"
              variant="outline"
              className="flex-1"
              onClick={() => setOpen(false)}
              disabled={isPending}
            >
              Cancel
            </Button>
            <Button type="submit" className="flex-1" disabled={isPending}>
              {isPending ? "Creating..." : "Create Account"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
