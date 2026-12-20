export {
  sendEvents as sendMetaEvents,
  metaConversions,
  getCapiEvent,
  type CapiEvent,
  type MetaConversionsOptions,
  type MetaConversionsResponse,
} from './meta-capi';
export { sendEvents as sendRedditEvents, redditConversions } from './reddit-conversions-api';
export { sendEvents as sendLinkedinEvents, linkedinConversions } from './linkedin-conversions-api';
export { sendEvents as sendOpenAIEvents, openaiConversions } from './openai-conversions-api';
export {
  sendEvents as sendTikTokEvents,
  tiktokConversions,
  getServerEvent as getTikTokEvent,
  type TikTokEvent,
  type TikTokUser,
  type TikTokConversionsOptions,
} from './tiktok-events-api';
export {
  createGoogleDataManager,
  type GoogleDataManager,
  type GoogleDataManagerCredentials,
  type GoogleDataManagerEvent,
  type GA4DataManagerEvent,
  type GoogleAdsBatch,
  type GoogleAdsConsent,
  type GA4Batch,
  type GoogleDataManagerResult,
  type GoogleDataManagerSkippedEvent,
} from './google-data-manager';

export {
  sendEvents as sendMicrosoftEvents,
  microsoftConversions,
  getServerEvent as getMicrosoftEvent,
  normalizeEmail as normalizeMicrosoftEmail,
  type MicrosoftEvent,
  type MicrosoftUserData,
  type MicrosoftCustomData,
  type MicrosoftConversionsOptions,
  type MicrosoftEventOptions,
  type MicrosoftConversionsResponse,
  type MicrosoftValidationDetail,
} from './microsoft-conversions-api';

export { ConversionsApiError } from './conversions-api-error';
export {
  setupConversions,
  conversionDestination,
  type ConversionDestination,
  type ConversionUser,
  type ConversionsOptions,
  type ServerEvent,
} from './setup-conversions';

export type { LinkedinConversionConfig } from './linkedin-conversions-api';
export type { EventActionSource } from './action-source';

export {
  resolveClickIdCookies,
  toSetCookieHeaders,
  parseFbc,
  formatFbc,
  parseGcl,
  formatGcl,
  parseUetMsclkid,
  formatUetMsclkid,
  formatMsclkid,
  isTtclid,
  FBC_COOKIE,
  RDT_CID_COOKIE,
  GCL_AW_COOKIE,
  GCL_GB_COOKIE,
  UET_MSCLKID_COOKIE,
  TTCLID_COOKIE,
  type ResolveClickIdCookiesInput,
  type ResolveClickIdCookiesResult,
  type ParsedFbc,
  type ParsedGcl,
} from '../click-id/index';
