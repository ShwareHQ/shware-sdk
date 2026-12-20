import { type Item, itemKey } from './gtag';
import type { EventName, TrackName, TrackProperties } from './types';

/**
 * A product in an event.
 * https://business-api.tiktok.com/portal/docs/report-app-web-offline-or-crm-events/v1.3
 */
export type Content = {
  /** The `sku_id` or `item_group_id` of the catalog, when there is one. */
  content_id: string;
  content_name?: string;
  content_category?: string;
  brand?: string;
  /** The price of a single item; `value` is the order's total. */
  price?: number;
  quantity?: number;
};

/** The `properties` object of an event: the order and its products. */
export type Properties = {
  contents?: Content[];
  content_ids?: string[];
  /** `product` when `content_id` is a `sku_id`, `product_group` when an `item_group_id`. */
  content_type?: 'product' | 'product_group';
  /** ISO 4217 code, e.g. `USD`. */
  currency?: string;
  /** The total of the order, as a number without a currency symbol. */
  value?: number;
  num_items?: number;
  search_string?: string;
  description?: string;
  order_id?: string;
  shop_id?: string;
  customer_type?: 'new' | 'returning';
};

/**
 * The standard events of a website. Names are case-sensitive.
 * https://business-api.tiktok.com/portal/docs/supported-events/v1.3
 */
export type StandardEvent =
  | 'AddPaymentInfo'
  | 'AddToCart'
  | 'AddToWishlist'
  | 'ApplicationApproval'
  | 'CompleteRegistration'
  | 'Contact'
  | 'CustomizeProduct'
  | 'Download'
  | 'FindLocation'
  | 'InitiateCheckout'
  | 'Lead'
  | 'Purchase'
  | 'Schedule'
  | 'Search'
  | 'StartTrial'
  | 'SubmitApplication'
  | 'Subscribe'
  | 'ViewContent';

export function mapItems(items?: Item[]): Properties {
  if (!items || items.length === 0) return {};
  const contents: Content[] = items.map((item) => ({
    content_id: itemKey(item),
    content_name: item.item_name,
    content_category: item.item_category,
    brand: item.item_brand,
    price: item.price,
    quantity: item.quantity ?? 1,
  }));

  return {
    contents,
    content_ids: contents.map((c) => c.content_id),
    content_type: 'product',
    num_items: items.reduce((acc, i) => acc + (i.quantity ?? 1), 0),
  };
}

type Mapped = { standard: true; event: StandardEvent; properties: Properties };
type Missed<F extends string> = { standard: false; event: F; properties: Properties };

/** The order of a revenue event: its total, in an upper-case currency, and its products. */
function order(p?: { currency?: string; value?: number; items?: Item[] }): Properties {
  return { currency: p?.currency?.toUpperCase(), value: p?.value, ...mapItems(p?.items) };
}

/**
 * The TikTok event a tracked event is reported as: one of its standard events, or a custom event
 * under the tracked name, which TikTok reports and builds audiences on but does not optimize for.
 */
export function mapTTQEvent<T extends EventName>(
  name: TrackName<T>,
  properties?: TrackProperties<T>
): Mapped | Missed<TrackName<T>> {
  const standard = (event: StandardEvent, mapped: Properties = {}): Mapped => ({
    standard: true,
    event,
    properties: mapped,
  });

  if (name === 'add_payment_info') {
    return standard(
      'AddPaymentInfo',
      order(properties as TrackProperties<'add_payment_info'> | undefined)
    );
  } else if (name === 'add_to_cart') {
    return standard('AddToCart', order(properties as TrackProperties<'add_to_cart'> | undefined));
  } else if (name === 'add_to_wishlist') {
    return standard(
      'AddToWishlist',
      order(properties as TrackProperties<'add_to_wishlist'> | undefined)
    );
  } else if (name === 'sign_up' || name === 'login') {
    return standard('CompleteRegistration');
  } else if (name === 'contact') {
    return standard('Contact');
  } else if (name === 'customize_product') {
    return standard('CustomizeProduct');
  } else if (name === 'find_location') {
    return standard('FindLocation');
  } else if (name === 'begin_checkout') {
    return standard(
      'InitiateCheckout',
      order(properties as TrackProperties<'begin_checkout'> | undefined)
    );
  } else if (name === 'generate_lead') {
    return standard('Lead', order(properties as TrackProperties<'generate_lead'> | undefined));
  } else if (name === 'purchase') {
    const p = properties as TrackProperties<'purchase'> | undefined;
    return standard('Purchase', { ...order(p), order_id: p?.transaction_id });
  } else if (name === 'schedule') {
    return standard('Schedule');
  } else if (name === 'search') {
    const p = properties as TrackProperties<'search'> | undefined;
    return standard('Search', { search_string: p?.search_term });
  } else if (name === 'trial_begin') {
    return standard('StartTrial', order(properties as TrackProperties<'trial_begin'> | undefined));
  } else if (name === 'submit_application') {
    return standard('SubmitApplication');
  } else if (name === 'subscribe') {
    return standard('Subscribe', order(properties as TrackProperties<'subscribe'> | undefined));
  } else if (name === 'view_item') {
    return standard('ViewContent', order(properties as TrackProperties<'view_item'> | undefined));
  } else {
    const value = properties && 'value' in properties ? properties.value : undefined;
    const currency = properties && 'currency' in properties ? properties.currency : undefined;
    return {
      standard: false,
      event: name,
      properties: {
        value: typeof value === 'number' ? value : undefined,
        currency: typeof currency === 'string' ? currency.toUpperCase() : undefined,
      },
    };
  }
}

/** Whether `mapTTQEvent` turns the event into a TikTok standard event rather than a custom one. */
export function isStandardTTQEvent(name: string): boolean {
  return mapTTQEvent(name as TrackName).standard;
}

/**
 * A phone number as TikTok hashes it: E.164, the country code behind a `+`, with no spaces,
 * parentheses or other symbols; anything else is not a usable number.
 */
export function normalizeTTQPhone(phone: string): string | undefined {
  const digits = phone
    .replace(/[\s().-]/g, '')
    .replace(/^\+/, '')
    .replace(/^00/, '');
  return /^[1-9]\d{6,14}$/.test(digits) ? `+${digits}` : undefined;
}
