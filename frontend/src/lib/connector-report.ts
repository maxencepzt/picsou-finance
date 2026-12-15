import { getErrorCode, getErrorDetail, getErrorStatus } from '@/lib/errors'

/**
 * Strict allowlist of typed connector error codes (`SidecarErrorCode` plus the
 * typed Revolut / Enable Banking codes already exposed to the frontend). Any
 * value outside this set is replaced by `UNKNOWN`, so free-text bank messages
 * never reach the UI as an error code.
 */
export const KNOWN_CONNECTOR_ERROR_CODES: ReadonlySet<string> = new Set([
  'INVALID_CREDENTIALS',
  'INVALID_OTP',
  'MFA_INVALID',
  'AUTH_ATTEMPT_EXPIRED',
  'SESSION_EXPIRED',
  'APP_VALIDATION_TIMEOUT',
  'APP_VALIDATION_CANCELLED',
  'SAFEKEY_TIMEOUT',
  'CAPTCHA_BLOCKED',
  'FRAUD_ACK_REQUIRED',
  'IDENTITY_SELECTION_UNSUPPORTED',
  'MFA_TYPE_UNSUPPORTED',
  'ACTION_REQUIRED',
  'INVESTOR_PROFILE_REQUIRED',
  'FIRST_VISIT_PENDING',
  'EMAIL_UNREACHABLE',
  'ACCOUNT_INACTIVE',
  'RATE_LIMITED',
  'MULTIPLE_CONTRACTS',
  'KEYPAD_CHANGED',
  'KEYPAD_EXPIRED',
  'INVALID_POSITIONS',
  'INVALID_SESSION_STATE',
  'PORTFOLIO_INCOMPLETE',
  'UPSTREAM_FORMAT_CHANGED',
  'UPSTREAM_UNAVAILABLE',
  'INVALID_DATA',
  'INTERNAL_ERROR',
  'HUMAN_VERIFICATION_REQUIRED',
  'ENABLE_BANKING_NOT_CONFIGURED',
  'ENABLE_BANKING_NO_ACCOUNTS',
  'SYNC_FAILED',
  'UNKNOWN',
])

/**
 * Extracts a typed, allowlisted error code from an Axios/API failure, never
 * returning free-text error messages or bank payloads.
 */
export function extractTypedErrorCode(err: unknown): string {
  const code = getErrorCode(err)
  if (code && KNOWN_CONNECTOR_ERROR_CODES.has(code)) return code
  if (getErrorStatus(err) === 429) return 'RATE_LIMITED'
  const detail = getErrorDetail(err)
  if (detail && KNOWN_CONNECTOR_ERROR_CODES.has(detail)) return detail
  return 'UNKNOWN'
}
