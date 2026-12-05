// lib/business/profile-update.ts
// Saving the owner's own restaurant profile: email, phone, business details and opening hours (docs/plans/audit-logging.md, 5.2).
// The server action (lib/actions/profile/actions.ts) and the route (app/api/profile/route.ts) both save through here, so the saving
// and the audit record are written in ONE place and ONE transaction: the profile changes together with its record, or not at all.
// (It used to be five separate pgrest requests in each of the two, which cannot share a transaction.)
//
// The record says WHICH fields changed ("phone_number", "hours"), never what they were changed to or from: an email address and a
// phone number are personal data, and a restaurant's description is free text.
import { withTransaction } from "@/lib/db";
import type { AuditContext } from "@/lib/audit/envelope";
import { recordAudit } from "@/lib/audit/record";

const DAY_NAMES: Record<string, string> = { Mon: "monday", Tue: "tuesday", Wed: "wednesday", Thu: "thursday", Fri: "friday", Sat: "saturday", Sun: "sunday" };

export interface ProfileChange {
  email?: string;
  phoneNumber?: string;
  businessType?: string;
  location?: string;
  description?: string;
  logoUrl?: string;
  coverPhotoUrl?: string;
  hours?: { days: string[]; opening: string; closing: string };
}

export type ProfileSaveResult = { ok: true; fields: string[] } | { ok: false; code: "email_in_use" | "not_found" };

const hhmm = (time: string) => time.slice(0, 5);

export async function saveProfile(input: { userId: string; businessId: string; change: ProfileChange; audit: AuditContext }): Promise<ProfileSaveResult> {
  const { userId, businessId, change, audit } = input;
  try {
    return await withTransaction(async (client): Promise<ProfileSaveResult> => {
      const { rows } = await client.query<{
        email: string; phone_number: string | null; business_type: string | null; location: string | null; description: string | null;
        logo_url: string | null; cover_photo_url: string | null;
      }>(
        `SELECT u.email, p.phone_number, b.business_type, b.location, b.description, b.logo_url, b.cover_photo_url
           FROM public.business_information b
           JOIN public.user_profiles p ON p.id = b.user_id
           JOIN public.users u ON u.id = b.user_id
          WHERE b.id = $1 AND b.user_id = $2
            FOR UPDATE OF b`,
        [businessId, userId],
      );
      const before = rows[0];
      if (!before) return { ok: false, code: "not_found" };
      const fields: string[] = [];

      const email = change.email?.toLowerCase().trim();
      if (email && email !== before.email) {
        await client.query(`UPDATE public.users SET email = $2, updated_at = now() WHERE id = $1`, [userId, email]);
        fields.push("email");
      }
      if (change.phoneNumber) {
        await client.query(`UPDATE public.user_profiles SET phone_number = $2 WHERE id = $1`, [userId, change.phoneNumber]);
        if (change.phoneNumber !== before.phone_number) fields.push("phone_number");
      }

      const sets: Array<[column: string, value: string, field: string, previous: string | null]> = [];
      if (change.businessType) sets.push(["business_type", change.businessType, "business_type", before.business_type]);
      if (change.location) sets.push(["location", change.location, "location", before.location]);
      if (change.description !== undefined) sets.push(["description", change.description, "description", before.description]);
      if (change.logoUrl) sets.push(["logo_url", change.logoUrl, "logo", before.logo_url]);
      if (change.coverPhotoUrl) sets.push(["cover_photo_url", change.coverPhotoUrl, "cover_photo", before.cover_photo_url]);
      if (sets.length > 0) {
        // Column names come from the fixed list above, never from the request.
        const assignments = sets.map(([column], i) => `${column} = $${i + 2}`).join(", ");
        await client.query(`UPDATE public.business_information SET ${assignments} WHERE id = $1`, [businessId, ...sets.map(([, value]) => value)]);
        for (const [, value, field, previous] of sets) if ((previous ?? "") !== value) fields.push(field);
      }

      if (change.hours) {
        const hours = change.hours;
        const wanted = hours.days.map((day) => `${DAY_NAMES[day] ?? day.toLowerCase()}|${hhmm(hours.opening)}|${hhmm(hours.closing)}`).sort();
        const { rows: existing } = await client.query<{ day_of_week: string; opening_time: string; closing_time: string }>(
          `SELECT day_of_week, opening_time::text AS opening_time, closing_time::text AS closing_time FROM public.business_hours WHERE business_id = $1`,
          [businessId],
        );
        const have = existing.map((h) => `${h.day_of_week}|${hhmm(h.opening_time)}|${hhmm(h.closing_time)}`).sort();
        await client.query(`DELETE FROM public.business_hours WHERE business_id = $1`, [businessId]);
        for (const day of hours.days) {
          await client.query(
            `INSERT INTO public.business_hours (business_id, day_of_week, opening_time, closing_time, is_closed) VALUES ($1, $2, $3, $4, false)`,
            [businessId, DAY_NAMES[day] ?? day.toLowerCase(), hours.opening, hours.closing],
          );
        }
        if (JSON.stringify(wanted) !== JSON.stringify(have)) fields.push("hours");
      }

      if (fields.length > 0) await recordAudit(client, audit, { action: "account.profile.update", detail: { fields } });
      return { ok: true, fields };
    });
  } catch (error) {
    // 23505 on the email is the unique-email violation: say so, as before.
    if ((error as { code?: string } | null)?.code === "23505") return { ok: false, code: "email_in_use" };
    throw error;
  }
}
