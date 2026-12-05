// components/rejection-reason-modal.tsx - Approach 1: Auto-delete version
"use client";

import { useState } from "react";
import { Button } from "@/components/ui/shadcn-button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface RejectionReasonModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: (reason?: string) => void;
  businessName: string;
  loading: boolean;
}

const commonReasons = [
  "Incomplete business license documentation",
  "Business license appears to be invalid or expired",
  "Business information does not meet our requirements",
  "Missing required documentation",
  "Business type not supported on our platform",
  "Application contains false or misleading information",
];

export default function RejectionReasonModal({
  isOpen,
  onClose,
  onConfirm,
  businessName,
  loading,
}: RejectionReasonModalProps) {
  const [selectedReason, setSelectedReason] = useState<string>("");
  const [customReason, setCustomReason] = useState<string>("");
  const [useCustomReason, setUseCustomReason] = useState<boolean>(false);

  const handleConfirm = () => {
    const finalReason = useCustomReason ? customReason : selectedReason;
    onConfirm(finalReason.trim() || undefined);
  };

  const handleClose = () => {
    if (!loading) {
      setSelectedReason("");
      setCustomReason("");
      setUseCustomReason(false);
      onClose();
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(next) => !next && handleClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Reject registration</DialogTitle>
          <DialogDescription>{businessName}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <p className="text-sm text-gray-600">
            Please provide a reason for rejecting this registration. This will
            be included in the email sent to the applicant.
          </p>

          {/* Common Reasons */}
          {!useCustomReason && (
            <div className="space-y-3">
              <label className="text-sm font-medium text-gray-700">
                Select a reason:
              </label>
              <div className="space-y-2">
                {commonReasons.map((reason, index) => (
                  <label
                    key={index}
                    className={`flex items-start space-x-3 p-3 rounded-lg border cursor-pointer transition-colors ${
                      selectedReason === reason
                        ? "border-red-200 bg-red-50"
                        : "border-gray-200 hover:border-gray-300 hover:bg-gray-50"
                    }`}
                  >
                    <input
                      type="radio"
                      name="rejectionReason"
                      value={reason}
                      checked={selectedReason === reason}
                      onChange={(e) => setSelectedReason(e.target.value)}
                      className="mt-1 text-red-600 focus:ring-red-500"
                      disabled={loading}
                    />
                    <span className="text-sm text-gray-700 leading-relaxed">
                      {reason}
                    </span>
                  </label>
                ))}
              </div>
            </div>
          )}

          {/* Custom Reason */}
          {useCustomReason && (
            <div className="space-y-3">
              <label className="text-sm font-medium text-gray-700">
                Custom reason:
              </label>
              <textarea
                value={customReason}
                onChange={(e) => setCustomReason(e.target.value)}
                placeholder="Enter your custom rejection reason..."
                className="w-full h-24 px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-red-500 focus:border-red-500 resize-none"
                disabled={loading}
              />
            </div>
          )}

          {/* Toggle Custom Reason */}
          <button
            type="button"
            onClick={() => {
              setUseCustomReason(!useCustomReason);
              setSelectedReason("");
              setCustomReason("");
            }}
            disabled={loading}
            className="text-sm text-blue-600 hover:text-blue-700 underline disabled:opacity-50"
          >
            {useCustomReason
              ? "Choose from common reasons"
              : "Write custom reason"}
          </button>

          {/* Info about rejection */}
          <div className="pt-2 border-t border-gray-100">
            <p className="text-xs text-gray-500">
              The user will receive an email with your feedback and can apply
              again immediately after account deletion.
            </p>
          </div>
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={handleClose} disabled={loading}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            onClick={handleConfirm}
            disabled={loading}
          >
            {loading ? "Rejecting..." : "Reject"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
