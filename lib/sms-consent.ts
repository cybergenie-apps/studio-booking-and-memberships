import type { AppRecord, Profile, RecordData, RecordDraft } from "./model";
import { isOperator, stringValue } from "./model";
import { AppError, e164 } from "./validation";

export function hasSmsConsent(data: RecordData, phone: string) {
  return !!phone && data.sms_consent === true && data.sms_consent_phone === phone &&
    data.sms_consent_source === "staff" && !!data.sms_consent_recorded_by &&
    Number.isFinite(Date.parse(stringValue(data.sms_consent_at)));
}

export function prepareSmsContact(data: RecordData, draft: RecordDraft, previous?: AppRecord, profile?: Profile) {
  const phone = e164(stringValue(data.phone));
  const before = previous?.data;
  if (before && e164(stringValue(before.phone)) !== phone) {
    data.sms_consent_review_required = before.sms_consent === true || data.sms_consent === true ||
      data.sms_consent_review_required === true;
    data.sms_consent = false;
    return;
  }
  if (data.sms_consent !== true) {
    if (before?.sms_consent === true) data.sms_consent_review_required = false;
    return;
  }
  if (before && hasSmsConsent(before,phone)) return;
  if (!profile || !isOperator(profile) || draft.data?.sms_consent !== true) {
    data.sms_consent = false;
    data.sms_consent_review_required = true;
    return;
  }
  if (!phone) throw new AppError("Enter a valid mobile number before recording text permission.",409,"CONSENT");
  data.sms_consent_phone = phone;
  data.sms_consent_at = new Date().toISOString();
  data.sms_consent_source = "staff";
  data.sms_consent_recorded_by = profile.id;
  data.sms_consent_review_required = false;
}
