"use client";

import ConfirmIdentity, { type Confirmation } from "@/components/employee/ConfirmIdentity";
import { useState, useTransition, useEffect } from "react";
import { Eye, EyeOff } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/shadcn-button";
import { Label } from "@/components/ui/label";
import {
  updateWaiterUsername,
  updateWaiterPassword,
} from "@/lib/actions/employee/actions";
import { Waiter } from "@/lib/types/employee";
import toast from "react-hot-toast";

interface Props {
  waiter: Waiter | null;
  open: boolean;
  onClose: () => void;
  onUpdated: (updated: Partial<Waiter> & { id: string }) => void;
  /** How this person proves it is them: a password, or Google (and whether they just did). */
  confirmation: Confirmation;
}

function PasswordInput({
  id,
  value,
  onChange,
  placeholder,
  disabled,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  disabled?: boolean;
}) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <Input
        id={id}
        type={show ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        disabled={disabled}
        className="pr-11"
        autoComplete="new-password"
      />
      <button
        type="button"
        onClick={() => setShow((s) => !s)}
        className="absolute right-0 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center text-muted-foreground hover:text-foreground"
        aria-label={show ? "Hide password" : "Show password"}
        aria-pressed={show}
      >
        {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  );
}

export default function EditEmployeeModal({
  waiter,
  open,
  onClose,
  onUpdated,
  confirmation: initialConfirmation,
}: Props) {
  const [isPending, startTransition] = useTransition();
  // A Google confirmation lasts a few minutes; if the server says it ran out, the dialog asks for it again.
  const [expired, setExpired] = useState(false);
  const confirmation: Confirmation = expired ? { mode: initialConfirmation.mode, confirmed: false } : initialConfirmation;
  const needsPassword = confirmation.mode === "password";

  // Username tab state
  const [newUsername, setNewUsername] = useState("");
  const [usernameOwnerPwd, setUsernameOwnerPwd] = useState("");

  // Password tab state
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordOwnerPwd, setPasswordOwnerPwd] = useState("");

  // Reset form whenever the modal opens for a new waiter
  useEffect(() => {
    if (open) {
      setNewUsername(waiter?.username ?? "");
      setUsernameOwnerPwd("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordOwnerPwd("");
    }
  }, [open, waiter]);

  const handleUsernameSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!waiter) return;
    if (!newUsername.trim()) {
      toast.error("Username is required");
      return;
    }
    if (needsPassword && !usernameOwnerPwd) {
      toast.error("Enter your account password to confirm");
      return;
    }
    if (!needsPassword && !confirmation.confirmed) {
      toast.error("Confirm with Google first");
      return;
    }
    startTransition(async () => {
      const result = await updateWaiterUsername(
        waiter.id,
        newUsername.trim(),
        usernameOwnerPwd,
      );
      if (result.success) {
        toast.success("Username updated");
        onUpdated({
          id: waiter.id,
          username: newUsername.trim().toLowerCase(),
        });
        onClose();
      } else {
        if (result.needsGoogle) setExpired(true);
        toast.error(result.error ?? "Failed to update username");
      }
    });
  };

  const handlePasswordSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!waiter) return;
    if (newPassword.length < 6) {
      toast.error("Password must be at least 6 characters");
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error("Passwords do not match");
      return;
    }
    if (needsPassword && !passwordOwnerPwd) {
      toast.error("Enter your account password to confirm");
      return;
    }
    if (!needsPassword && !confirmation.confirmed) {
      toast.error("Confirm with Google first");
      return;
    }
    startTransition(async () => {
      const result = await updateWaiterPassword(
        waiter.id,
        newPassword,
        passwordOwnerPwd,
      );
      if (result.success) {
        toast.success("Password reset successfully");
        onClose();
      } else {
        if (result.needsGoogle) setExpired(true);
        toast.error(result.error ?? "Failed to reset password");
      }
    });
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Edit staff account</DialogTitle>
          <DialogDescription>
            Update{" "}
            <span className="font-medium text-foreground">
              {waiter?.username}
            </span>
            &apos;s credentials. {needsPassword ? "Your account password is required to confirm changes." : "Confirm with Google to save changes."}
          </DialogDescription>
        </DialogHeader>

        <Tabs defaultValue="username" className="mt-2">
          <TabsList className="w-full h-11 md:h-9 bg-transparent border-b rounded-none p-0 gap-0">
            <TabsTrigger
              value="username"
              className="flex-1 h-full rounded-none border-b-2 border-transparent data-[state=active]:border-primary-strong data-[state=active]:text-primary-ink data-[state=active]:shadow-none data-[state=active]:bg-transparent text-muted-foreground font-medium transition-colors"
            >
              Username
            </TabsTrigger>
            <TabsTrigger
              value="password"
              className="flex-1 h-full rounded-none border-b-2 border-transparent data-[state=active]:border-primary-strong data-[state=active]:text-primary-ink data-[state=active]:shadow-none data-[state=active]:bg-transparent text-muted-foreground font-medium transition-colors"
            >
              Reset Password
            </TabsTrigger>
          </TabsList>

          {/* ── Username tab ── */}
          <TabsContent value="username" className="mt-4">
            <form onSubmit={handleUsernameSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="new-username">New username</Label>
                <Input
                  id="new-username"
                  value={newUsername}
                  onChange={(e) => setNewUsername(e.target.value)}
                  placeholder="e.g. john_doe"
                  disabled={isPending}
                  autoComplete="off"
                />
                <p className="text-xs text-muted-foreground">
                  3–30 characters · letters, numbers, underscores only
                </p>
              </div>
              <ConfirmIdentity
                confirmation={confirmation}
                htmlFor="owner-pwd-username"
                passwordLabel="Your account password"
                passwordField={
                  <PasswordInput
                      id="owner-pwd-username"
                      value={usernameOwnerPwd}
                      onChange={setUsernameOwnerPwd}
                      placeholder="Confirm with your password"
                      disabled={isPending}
                  />
                }
              />
              <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
                <Button
                  type="button"
                  variant="outline"
                  onClick={onClose}
                  disabled={isPending}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={isPending}>
                  {isPending ? "Saving…" : "Update username"}
                </Button>
              </div>
            </form>
          </TabsContent>

          {/* ── Password tab ── */}
          <TabsContent value="password" className="mt-4">
            <form onSubmit={handlePasswordSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="new-password">New password</Label>
                <PasswordInput
                  id="new-password"
                  value={newPassword}
                  onChange={setNewPassword}
                  placeholder="At least 6 characters"
                  disabled={isPending}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="confirm-password">Confirm new password</Label>
                <PasswordInput
                  id="confirm-password"
                  value={confirmPassword}
                  onChange={setConfirmPassword}
                  placeholder="Repeat new password"
                  disabled={isPending}
                />
              </div>
              <ConfirmIdentity
                confirmation={confirmation}
                htmlFor="owner-pwd-password"
                passwordLabel="Your account password"
                passwordField={
                  <PasswordInput
                      id="owner-pwd-password"
                      value={passwordOwnerPwd}
                      onChange={setPasswordOwnerPwd}
                      placeholder="Confirm with your password"
                      disabled={isPending}
                  />
                }
              />
              <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
                <Button
                  type="button"
                  variant="outline"
                  onClick={onClose}
                  disabled={isPending}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={isPending}>
                  {isPending ? "Saving…" : "Reset password"}
                </Button>
              </div>
            </form>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
