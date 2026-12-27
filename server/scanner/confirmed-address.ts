declare const confirmed: unique symbol;

/**
 * An address that was just checked to belong to the device about to be scanned. Routers hand addresses out again, so a
 * remembered one may be another device now. Only `currentAddress` in discovery.ts makes one.
 */
export type ConfirmedAddress = string & { readonly [confirmed]: true };
