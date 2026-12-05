// lib/services/password-reset.ts
import { supabaseAdmin } from "@/lib/supabase/server";
import { destroyAllSessions, hasPassword, hashPassword } from "@/lib/auth/session";
import { mayUsePassword } from "@/lib/auth/password-policy";
import { queryOne, withTransaction } from "@/lib/db";
import { recordAudit } from "@/lib/audit/record";
import { securityContext } from "@/lib/audit/security";
import crypto from "crypto";

export interface PasswordResetToken {
  id: string;
  user_id: string;
  email: string;
  token: string;
  otp_code: string;
  expires_at: string;
  used: boolean;
  attempts: number;
  max_attempts: number;
  created_at: string;
  updated_at: string;
}

export interface CreateTokenResult {
  success: boolean;
  token?: string;
  otpCode?: string;
  expiresAt?: Date;
  error?: string;
}

export interface ValidateOtpResult {
  success: boolean;
  token?: string;
  error?: string;
  attemptsRemaining?: number;
}

export interface ResetPasswordResult {
  success: boolean;
  error?: string;
}

export class PasswordResetService {
  private static readonly OTP_LENGTH = 6;
  private static readonly TOKEN_EXPIRY_MINUTES = 5; // Production: 5 minutes
  private static readonly MAX_ATTEMPTS = 3;
  private static lastCleanup: Date | null = null;
  private static readonly CLEANUP_INTERVAL_MINUTES = 2; // Run cleanup every 2 minutes

  /**
   * Generate a secure random OTP code
   */
  private static generateOtpCode(): string {
    // Generate a secure 6-digit OTP
    const digits = crypto.randomBytes(3);
    let otp = "";
    for (let i = 0; i < 3; i++) {
      otp += (digits[i] % 100).toString().padStart(2, "0");
    }
    return otp.slice(0, this.OTP_LENGTH);
  }

  /**
   * Generate a secure token for the reset process
   */
  private static generateSecureToken(): string {
    return crypto.randomBytes(32).toString("hex");
  }

  /**
   * Check if user exists and get their information
   */
  static async checkUserExists(
    email: string
  ): Promise<{ exists: boolean; userId?: string; error?: string }> {
    try {
      // Check in auth.users using admin client
      const { data: authUsers, error: authError } =
        await supabaseAdmin.auth.admin.listUsers();

      if (authError) {
        console.error("Auth error:", authError.message);
        return { exists: false, error: "Failed to verify user" };
      }

      const authUser = authUsers.users.find(
        (user) => user.email?.toLowerCase() === email.toLowerCase()
      );

      if (!authUser) {
        return { exists: false };
      }

      // Check if user has a profile
      const { data: profile, error: profileError } = await supabaseAdmin
        .from("user_profiles")
        .select("id, status, role")
        .eq("id", authUser.id)
        .single();

      if (profileError) {
        console.error("Profile error:", profileError.message);
        return { exists: false, error: "User profile not found" };
      }

      // A role whose password sign-in is switched off has nothing to reset: it answers as an unknown address does.
      if (!mayUsePassword(profile.role)) return { exists: false };

      // Only allow password reset for approved users
      if (profile.status !== "approved") {
        return {
          exists: false,
          error: "Account not approved for password reset",
        };
      }

      // An account that signs in with Google only has no password to reset: a reset link must not be a way to
      // give it one. It answers exactly as an unknown address does.
      if (!(await hasPassword(authUser.id))) return { exists: false };

      return { exists: true, userId: authUser.id };
    } catch (error) {
      console.error("Error checking user existence:", error);
      return { exists: false, error: "Failed to verify user" };
    }
  }

  /**
   * Create a new password reset token and OTP
   */
  static async createPasswordResetToken(
    email: string
  ): Promise<CreateTokenResult> {
    try {
      // Clean up expired tokens first (smart cleanup)
      await this.performSmartCleanup();

      // Check if user exists
      const userCheck = await this.checkUserExists(email);
      if (!userCheck.exists) {
        return {
          success: false,
          error: userCheck.error || "No account found with this email address",
        };
      }

      const userId = userCheck.userId!;
      const token = this.generateSecureToken();
      const otpCode = this.generateOtpCode();
      const expiresAt = new Date(
        Date.now() + this.TOKEN_EXPIRY_MINUTES * 60 * 1000
      );

      // Clean up any existing tokens for this user
      await supabaseAdmin
        .from("password_reset_tokens")
        .delete()
        .eq("user_id", userId);

      // Create new token
      const { error } = await supabaseAdmin
        .from("password_reset_tokens")
        .insert({
          user_id: userId,
          email: email.toLowerCase(),
          token,
          otp_code: otpCode,
          expires_at: expiresAt.toISOString(),
          max_attempts: this.MAX_ATTEMPTS,
        })
        .select()
        .single();

      if (error) {
        console.error("Error creating reset token:", error);
        return { success: false, error: "Failed to create reset token" };
      }

      return {
        success: true,
        token,
        otpCode,
        expiresAt,
      };
    } catch (error) {
      console.error("Error in createPasswordResetToken:", error);
      return { success: false, error: "Internal server error" };
    }
  }

  /**
   * Validate OTP code and return secure token if valid
   */
  static async validateOtp(
    email: string,
    otpCode: string
  ): Promise<ValidateOtpResult> {
    try {
      // Clean up expired tokens first (smart cleanup)
      await this.performSmartCleanup();

      // Find the most recent valid token for this email
      const { data: tokenData, error: fetchError } = await supabaseAdmin
        .from("password_reset_tokens")
        .select("*")
        .eq("email", email.toLowerCase())
        .eq("used", false)
        .gte("expires_at", new Date().toISOString())
        .order("created_at", { ascending: false })
        .limit(1)
        .single();

      if (fetchError || !tokenData) {
        return {
          success: false,
          error:
            "Invalid or expired reset request. Please request a new password reset.",
        };
      }

      // Check if max attempts exceeded
      if (tokenData.attempts >= tokenData.max_attempts) {
        return {
          success: false,
          error:
            "Maximum attempts exceeded. Please request a new password reset.",
        };
      }

      // Check if OTP matches
      if (tokenData.otp_code !== otpCode) {
        // Increment attempts
        await supabaseAdmin
          .from("password_reset_tokens")
          .update({ attempts: tokenData.attempts + 1 })
          .eq("id", tokenData.id);

        const attemptsRemaining =
          tokenData.max_attempts - (tokenData.attempts + 1);

        return {
          success: false,
          error: `Invalid OTP code. ${attemptsRemaining} attempts remaining.`,
          attemptsRemaining,
        };
      }

      // OTP is valid - mark it as used for OTP verification
      // But keep it active for password reset
      await supabaseAdmin
        .from("password_reset_tokens")
        .update({
          attempts: tokenData.attempts + 1, // Track the successful attempt
        })
        .eq("id", tokenData.id);

      return {
        success: true,
        token: tokenData.token,
      };
    } catch (error) {
      console.error("Error in validateOtp:", error);
      return { success: false, error: "Internal server error" };
    }
  }

  /**
   * Reset password using valid token.
   *
   * ONE transaction: the token is locked, the account is checked again, the password changes, the tokens go, and the security
   * event is written, or none of it happens (docs/plans/audit-logging.md, 5.3). Other sessions are ended after the commit.
   */
  static async resetPassword(
    token: string,
    newPassword: string,
    headers: Headers
  ): Promise<ResetPasswordResult> {
    const invalid: ResetPasswordResult = {
      success: false,
      error: "Invalid or expired reset token. Please start the password reset process again.",
    };
    try {
      // Cheap look first, so a made-up token never costs a password hash.
      const known = await queryOne<{ id: string }>(
        `SELECT id FROM public.password_reset_tokens WHERE token = $1 AND used = false AND expires_at >= now()`,
        [token],
      );
      if (!known) return invalid;

      // Hashing is slow; do it before the transaction opens so no lock is held while it runs.
      const hash = await hashPassword(newPassword);

      const userId = await withTransaction(async (client): Promise<string | null> => {
        const found = await client.query<{ user_id: string }>(
          `SELECT user_id FROM public.password_reset_tokens WHERE token = $1 AND used = false AND expires_at >= now() FOR UPDATE`,
          [token],
        );
        if (!found.rows[0]) return null;
        const id = found.rows[0].user_id;

        // Checked again here, not only when the token was issued: an account with no password never gets one by reset,
        // and neither does one whose role has moved to Google since the link was sent (updateAccount refuses that too).
        const account = await client.query<{ password_hash: string | null; role: string | null; label: string | null; business_id: string | null }>(
          `SELECT u.password_hash, p.role, coalesce(p.username, u.email) AS label, coalesce(b.id, p.employer_business_id) AS business_id
             FROM public.users u
             LEFT JOIN public.user_profiles p ON p.id = u.id
             LEFT JOIN public.business_information b ON b.user_id = u.id
            WHERE u.id = $1 FOR UPDATE OF u`,
          [id],
        );
        const row = account.rows[0];
        if (!row || row.password_hash === null || !mayUsePassword(row.role)) return null;

        await client.query(`UPDATE public.users SET password_hash = $2, updated_at = now() WHERE id = $1`, [id, hash]);
        await client.query(`DELETE FROM public.password_reset_tokens WHERE user_id = $1`, [id]);
        await recordAudit(
          client,
          securityContext(headers, { id, role: row.role, label: row.label, businessId: row.business_id }),
          { action: "auth.password.reset", target: { type: "user", id, label: row.label } },
        );
        return id;
      });
      if (!userId) return invalid;

      // A changed password ends every session the account has.
      await destroyAllSessions(userId);
      return { success: true };
    } catch (error) {
      console.error("Error in resetPassword:", error);
      return { success: false, error: "Internal server error" };
    }
  }

  /**
   * Clean up expired tokens (utility function)
   */
  /**
   * Smart cleanup that only runs if enough time has passed since last cleanup
   */
  private static async performSmartCleanup(): Promise<void> {
    const now = new Date();
    const shouldCleanup =
      !this.lastCleanup ||
      now.getTime() - this.lastCleanup.getTime() >
        this.CLEANUP_INTERVAL_MINUTES * 60 * 1000;

    if (shouldCleanup) {
      await this.cleanupExpiredTokens();
      this.lastCleanup = now;
    }
  }

  static async cleanupExpiredTokens(): Promise<void> {
    try {
      const now = new Date().toISOString();

      // Delete expired tokens and used tokens in separate operations for clarity
      const { error: expiredError } = await supabaseAdmin
        .from("password_reset_tokens")
        .delete()
        .lt("expires_at", now);

      if (expiredError) {
        console.error("Error deleting expired tokens:", expiredError);
      }

      const { error: usedError } = await supabaseAdmin
        .from("password_reset_tokens")
        .delete()
        .eq("used", true);

      if (usedError) {
        console.error("Error deleting used tokens:", usedError);
      }

      if (expiredError || usedError) {
        throw new Error("Failed to cleanup some tokens");
      }

      console.log("Successfully cleaned up expired and used tokens at:", now);
    } catch (error) {
      console.error("Error cleaning up expired tokens:", error);
      throw error; // Re-throw to handle in calling code
    }
  }

  /**
   * Get token information for debugging (be careful with this in production)
   */
  static async getTokenInfo(
    token: string
  ): Promise<{ valid: boolean; expiresAt?: Date; used?: boolean }> {
    try {
      const { data: tokenData } = await supabaseAdmin
        .from("password_reset_tokens")
        .select("expires_at, used")
        .eq("token", token)
        .single();

      if (!tokenData) {
        return { valid: false };
      }

      const expiresAt = new Date(tokenData.expires_at);
      const isExpired = expiresAt < new Date();

      return {
        valid: !isExpired && !tokenData.used,
        expiresAt,
        used: tokenData.used,
      };
    } catch {
      return { valid: false };
    }
  }
}

export default PasswordResetService;
